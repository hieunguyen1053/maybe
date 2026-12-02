import Papa from 'papaparse'

export type CsvCell = string | null

export function stripCsvCell(value:string) {
  return value.replace(/^[\x00\t-\r ]+|[\x00\t-\r ]+$/g,'')
}

// Papa returns the same empty string for both an omitted field and a quoted
// empty field. Recover that distinction from the source span of each row.
function readCells(raw:string,values:string[],separator:string):CsvCell[] {
  let offset=0
  return values.map((value)=>{
    const first=raw[offset]
    const missing=value==='' && (first===undefined || first===separator || first==='\r' || first==='\n')
    let scan=offset
    if (first==='"') {
      scan=raw.indexOf('"',offset+1)
      while (scan!==-1 && raw[scan+1]==='"') scan=raw.indexOf('"',scan+2)
      scan=scan===-1?raw.length:scan+1
    }
    const next=raw.indexOf(separator,scan)
    offset=next===-1?raw.length:next+1
    return missing?null:stripCsvCell(value)
  })
}

export function parseImportCsv(text:string,separator:string) {
  const source=stripCsvCell(text.replace(/^\uFEFF/,''))
  const records:CsvCell[][]=[]
  let headers:string[]|undefined
  let cursor=0
  let invalid=false
  Papa.parse<string[]>(source,{delimiter:separator,step(result) {
    if (result.errors.length) invalid=true
    if (headers) records.push(readCells(source.slice(cursor,result.meta.cursor),result.data,separator))
    else headers=result.data
    cursor=result.meta.cursor
  }})
  return {headers:headers??[],rows:records,valid:!invalid && Boolean(headers?.length) && records.length>0}
}
