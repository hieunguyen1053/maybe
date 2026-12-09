import { z } from 'zod'
import { decimal, Money } from '../../../lib/money'
import { familyToday, first, InputError, sql, touchLedger } from '../application_record'
import { deleteHolding, holdingAverageCosts } from '../holding'
import { deleteEntry, getAccount, getSecurity, rateStatement, saveSecurity, saveTrade, saveValuation, updateTradeEntry, type Entry } from '../ledger'
import { currentSecurityPrice, priceStatement } from '../security'
import { currencyCode, day, id, money, name, notes, pageInput, pageResult, queryPage, requestId, type ToolRegistry } from './tools'

const accountFilter = {account_id:id.optional()}
const positionId = z.object({account_id:id,security_id:id})
const tradeId = z.object({trade_id:id})
const valuationId = z.object({valuation_id:id})
const securityId = z.object({security_id:id})
const ticker = z.string().trim().min(1).max(36)
const exchange = z.string().trim().max(40)
const positiveMoney = money.refine((value)=>new Money(value).gt(0),'Enter a positive amount.')
const tradeFields = {date:day,side:z.enum(['buy','sell']),quantity:positiveMoney,price:positiveMoney,
  currency:currencyCode.optional(),name:name.optional()}
const valuationFields = {date:day,amount:money,name:name.optional(),notes:notes.optional()}
const securityFields = {ticker,exchange:exchange.optional(),name,currency:currencyCode}
const priceKey = {security_id:id,date:day,currency:currencyCode}
const rateKey = {from_currency:currencyCode,to_currency:currencyCode,date:day}

function serializeEntry(entry:Entry,kind:'trade'|'valuation') {
  const {account_id,date,name,amount,currency,notes}=entry
  const id = kind==='trade'?entry.trade_id:entry.valuation_id
  return {id:id??entry.id,account_id,date,name,amount,currency,notes,
    ...(kind==='trade'?{security_id:entry.security_id,quantity:entry.quantity,price:entry.price,excluded:Boolean(entry.excluded),
      side:new Money(entry.quantity??0).isNegative()?'sell':'buy'}:{valuation_type:entry.valuation_type})}
}

export function registerInvestments({db,env,familyId,register,createOnce}:ToolRegistry) {
  const compute=env.COMPUTE.getByName('report')
  async function holdingAccount(accountId:string) {
    await getAccount(db,accountId,familyId)
    const [account]=await compute.accountsById([accountId])
    if (!account) throw new InputError('Account not found.',404)
    return account
  }
  async function holding(accountId:string,securityId:string) {
    const account=await holdingAccount(accountId)
    const position=account.holdings.find(({id})=>id===securityId)
    if (!position) throw new InputError('Holding not found.',404)
    return {account,position}
  }
  async function entry(kind:'trade'|'valuation',key:string,internal=false) {
    const column=internal?'id':kind==='trade'?'trade_id':'valuation_id'
    const found=await first<Entry>(db,`SELECT e.* FROM ledger e JOIN accounts a ON a.id=e.account_id
      WHERE e.kind=? AND (e.${column}=? OR (e.${column} IS NULL AND e.id=?)) AND a.family_id=?`,kind,key,key,familyId)
    if (!found) throw new InputError(`${kind==='trade'?'Trade':'Valuation'} not found.`,404)
    return found
  }

  register('list_holdings','List investment positions for an account.',z.object({...pageInput,account_id:id}),'read',async({account_id,...page})=>{
    const {holdings}=await holdingAccount(account_id)
    const start=(page.page-1)*page.page_size
    return pageResult(holdings.slice(start,start+page.page_size+1),page)
  })
  register('get_holding','Get position details, average cost and current quote.',positionId,'read',async({account_id,security_id})=>{
    const {account,position}=await holding(account_id,security_id)
    const day=await familyToday(db)
    const [costs,quote]=await Promise.all([holdingAverageCosts(db,account,[position],day),currentSecurityPrice(db,security_id,day)])
    return {...position,account_id,average_cost:costs.get(security_id)??null,quote}
  })
  register('delete_holding','Delete the trades that make up an account holding.',positionId,'change',async({account_id,security_id})=>{
    await holding(account_id,security_id)
    await deleteHolding(db,account_id,security_id,env.JOBS)
    return {account_id,deleted_security_id:security_id}
  })

  for (const kind of ['trade','valuation'] as const) {
    const column=kind==='trade'?'trade_id':'valuation_id'
    register(`list_${kind}s`,`List household ${kind} records, optionally for one account.`,z.object({...pageInput,...accountFilter}),'read',
      async({account_id,...page})=>{
        if (account_id) await getAccount(db,account_id,familyId)
        return queryPage(db,page,`SELECT COALESCE(e.${column},e.id) AS id,e.account_id,e.date,e.name,e.amount,e.currency,
          ${kind==='trade'?'e.security_id,e.quantity,e.price':'e.valuation_type'}
          FROM ledger e JOIN accounts a ON a.id=e.account_id WHERE a.family_id=? AND e.kind=? AND (? IS NULL OR a.id=?)
          ORDER BY e.date DESC,e.id`,familyId,kind,account_id??null,account_id??null)
      })
  }

  register('get_trade','Get a trade by ID.',tradeId,'read',async({trade_id})=>serializeEntry(await entry('trade',trade_id),'trade'))
  register('create_trade','Record a buy or sell in an investment or crypto account.',
    z.strictObject({...tradeFields,account_id:id,request_id:requestId,security_id:id.optional(),ticker:ticker.optional(),exchange:exchange.optional()}),
    'create',async(input)=>{
      const entryId=await createOnce('create_trade',input,async(receipt)=>{
        if (Boolean(input.security_id)===Boolean(input.ticker)) throw new InputError('Choose a security ID or a ticker.')
        const account=await getAccount(db,input.account_id,familyId)
        if (!['investment','crypto'].includes(account.type)) throw new InputError('Choose an investment or crypto account.')
        return saveTrade(db,input,env.JOBS,receipt)
      })
      return serializeEntry(await entry('trade',entryId,true),'trade')
    })
  register('update_trade','Update trade fields and recompute the trade value when quantity, side, or price changes.',
    tradeId.extend({...z.object(tradeFields).partial().shape,notes:notes.optional(),excluded:z.boolean().optional()}),'change',async({trade_id,...input})=>{
      const previous=await entry('trade',trade_id)
      const changes:Record<string,unknown>={...input}
      if (input.quantity!==undefined||input.price!==undefined||input.side!==undefined) {
        const prior=new Money(previous.quantity??0)
        const quantity=decimal(input.quantity??prior.abs().toFixed())
        const side=input.side??(prior.isNegative()?'sell':'buy')
        changes.quantity=(side==='sell'?quantity.negated():quantity).toFixed()
        changes.price=input.price??previous.price??'0'
      }
      await updateTradeEntry(db,previous,changes,env.JOBS)
      return serializeEntry(await entry('trade',trade_id),'trade')
    })
  register('delete_trade','Permanently delete a trade.',tradeId,'change',async({trade_id})=>{
    await deleteEntry(db,(await entry('trade',trade_id)).id,env.JOBS)
    return {deleted_id:trade_id}
  })

  register('get_valuation','Get a valuation by ID.',valuationId,'read',async({valuation_id})=>
    serializeEntry(await entry('valuation',valuation_id),'valuation'))
  register('create_valuation','Record an account valuation. A valuation on the same account and date is replaced.',
    z.strictObject({...valuationFields,account_id:id,request_id:requestId}),'change',async(input)=>{
      const entryId=await createOnce('create_valuation',input,(receipt)=>saveValuation(db,input,undefined,env.JOBS,receipt))
      return serializeEntry(await entry('valuation',entryId,true),'valuation')
    })
  register('update_valuation','Update an existing valuation.',
    valuationId.extend(z.object(valuationFields).partial().shape),'change',async({valuation_id,...input})=>{
      const previous=await entry('valuation',valuation_id)
      await saveValuation(db,{account_id:previous.account_id,date:previous.date,amount:previous.amount,...input},previous.id,env.JOBS)
      return serializeEntry(await entry('valuation',valuation_id),'valuation')
    })
  register('delete_valuation','Permanently delete a valuation.',valuationId,'change',async({valuation_id})=>{
    await deleteEntry(db,(await entry('valuation',valuation_id)).id,env.JOBS)
    return {deleted_id:valuation_id}
  })

  register('list_securities','List securities, optionally filtered by ticker or name.',z.object({...pageInput,search:name.optional()}),'read',
    ({search,...page})=>queryPage(db,page,`SELECT id,ticker,exchange,name,currency FROM securities
      WHERE instr(lower(ticker),lower(?))>0 OR instr(lower(name),lower(?))>0 OR ?=''
      ORDER BY ticker,exchange,id`,search??'',search??'',search??''))
  register('get_security','Get a security by ID.',securityId,'read',async({security_id})=>getSecurity(db,security_id))
  register('create_security','Create a security.',z.strictObject({...securityFields,request_id:requestId}),'create',async(input)=>{
    const id=await createOnce('create_security',input,(receipt)=>saveSecurity(db,input,undefined,receipt))
    return {id}
  })
  register('update_security','Update a security.',securityId.extend(z.object(securityFields).partial().shape),'change',
    async({security_id,...input})=>{
      await saveSecurity(db,{...await getSecurity(db,security_id),...input},security_id)
      return {id:security_id}
    })

  register('list_security_prices','List saved prices for a security.',securityId.extend(pageInput),'read',async({security_id,...page})=>{
    await getSecurity(db,security_id)
    return queryPage(db,page,'SELECT security_id,date,currency,price FROM market_prices WHERE security_id=? ORDER BY date DESC,currency',security_id)
  })
  register('get_security_price','Get a price by security, date and currency.',z.object(priceKey),'read',async(input)=>{
    const record=await first(db,'SELECT price FROM market_prices WHERE security_id=? AND date=? AND currency=?',
      input.security_id,input.date,input.currency)
    if (!record) throw new InputError('Price not found.',404)
    return {...input,quote:record}
  })
  register('update_security_price','Create or replace a price for this security, date and currency.',
    z.strictObject({...priceKey,price:positiveMoney}),'change',async(input)=>{
      const security=await getSecurity(db,input.security_id)
      await db.batch([priceStatement(db,security,input),touchLedger(db)])
      return input
    })
  register('list_exchange_rates','List exchange rates for a currency pair.',
    z.object({...pageInput,from_currency:currencyCode,to_currency:currencyCode}),'read',
    ({from_currency,to_currency,...page})=>queryPage(db,page,`SELECT from_currency,to_currency,date,rate FROM market_rates
      WHERE from_currency=? AND to_currency=? ORDER BY date DESC`,from_currency,to_currency))
  register('get_exchange_rate','Get an exchange rate by currency pair and date.',z.object(rateKey),'read',async(input)=>{
    const record=await first(db,'SELECT rate FROM market_rates WHERE from_currency=? AND to_currency=? AND date=?',
      input.from_currency,input.to_currency,input.date)
    if (!record) throw new InputError('Exchange rate not found.',404)
    return {...input,quote:record}
  })
  register('update_exchange_rate','Create or replace an exchange rate for a currency pair and date.',
    z.strictObject({...rateKey,rate:positiveMoney}),'change',async(input)=>{
      await db.batch([rateStatement(db,input),touchLedger(db)])
      return input
    })
}
