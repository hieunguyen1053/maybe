const darkSurface = [36, 36, 36]

function linearChannel(channel:number) {
  const value=channel/255
  return value<=0.04045?value/12.92:((value+0.055)/1.055)**2.4
}

function luminance([red,green,blue]:number[]) {
  return 0.2126*linearChannel(red)+0.7152*linearChannel(green)+0.0722*linearChannel(blue)
}

function contrastRatio(foreground:number[],background=darkSurface) {
  const [lighter,darker]=[luminance(foreground),luminance(background)].sort((left,right)=>right-left)
  return (lighter+0.05)/(darker+0.05)
}

export function darkThemeTextColor(color:string) {
  const match=/^#([\da-f]{6})$/i.exec(color)
  if(!match) return '#e7e7e7'
  const channels=match[1].match(/../g)!.map((channel)=>parseInt(channel,16))
  if(contrastRatio(channels)>=4.5) return color
  for(let amount=0.01;amount<=1;amount+=0.01) {
    const adjusted=channels.map((channel)=>Math.round(channel+(255-channel)*amount))
    if(contrastRatio(adjusted)>=4.5)
      return `#${adjusted.map((channel)=>channel.toString(16).padStart(2,'0')).join('')}`
  }
  return '#ffffff'
}

export function workerColorLabelStyle(color:string) {
  const safeColor=/^#[\da-f]{6}$/i.test(color)?color:'#737373'
  return `--worker-color-label:${safeColor};--worker-color-label-dark:${darkThemeTextColor(safeColor)}`
}
