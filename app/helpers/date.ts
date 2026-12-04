const months = ['January','February','March','April','May','June','July','August','September','October','November','December']

export function localTimestampFormatter(timeZone:string) {
  const formatter = new Intl.DateTimeFormat('en-US',{
    timeZone, year:'numeric', month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23',
  })
  return (value:Date|string,pattern:string)=>{
    const timestamp = value instanceof Date?value:new Date(value)
    if (Number.isNaN(timestamp.valueOf())) return String(value)
    const {year,month,day,hour,minute,second} = Object.fromEntries(formatter.formatToParts(timestamp).map(({type,value})=>[type,value]))
    const monthName = months[Number(month)-1]
    const hours = Number(hour)
    const hour12 = String(hours%12||12)
    const parts = {Y:year,m:month,d:day,e:String(Number(day)),H:hour,I:hour12.padStart(2,'0'),l:hour12,
      M:minute,S:second,b:monthName.slice(0,3),B:monthName,p:hours<12?'AM':'PM'}
    return pattern.replace(/%([YmdHeIlMSbBp])/g,(_,token:keyof typeof parts)=>parts[token])
  }
}

export function timeAgoInWords(value:string,now:Date) {
  const date = new Date(value)
  const minutes = Math.round(Math.abs(now.valueOf()-date.valueOf())/60_000)
  if (minutes<1) return 'less than a minute'
  if (minutes===1) return '1 minute'
  if (minutes<45) return `${minutes} minutes`
  if (minutes<90) return 'about 1 hour'
  if (minutes<1440) return `about ${Math.round(minutes/60)} hours`
  if (minutes<2520) return '1 day'
  if (minutes<43200) return `${Math.round(minutes/1440)} days`
  if (minutes<86400) return Math.round(minutes/43200)===1?'about 1 month':'about 2 months'
  if (minutes<525600) return `${Math.round(minutes/43200)} months`
  const years = minutes/525600
  const wholeYears = Math.floor(years)
  const fraction = years-wholeYears
  const count = fraction>=0.75?wholeYears+1:wholeYears
  return `${fraction<0.25?'about':fraction<0.75?'over':'almost'} ${count} ${count===1?'year':'years'}`
}
