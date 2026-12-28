import {createPeakstride} from '../peakstride.mjs'
import {processData} from './bridge.mjs'
async function load(url){
  const response=await fetch(url)
  if(!response.ok)throw Error('Cannot load the library')
  return response.arrayBuffer()
}

export async function execute(input,read=load){
  const bytes=await read(new URL('../peakstride.wasm',import.meta.url))
  const api=await createPeakstride(bytes)
  let wav=input.audio
  if(!wav){
    const n=48000
    wav=new Uint8Array(44+2*n)
    const v=new DataView(wav.buffer)
    for(const [offset,name] of [[0,'RIFF'],[8,'WAVEfmt '],[36,'data']])wav.set(new TextEncoder().encode(name),offset)
    for(const [offset,size] of [[4,wav.length-8],[16,16],[24,48000],[28,96000],[40,n*2]])v.setUint32(offset,size,true)
    for(const [offset,size] of [[20,1],[22,1],[32,2],[34,16]])v.setUint16(offset,size,true)
    let seed=2
    for(let i=0;i<n;i++){
      seed=(Math.imul(1664525,seed)+1013904223)>>>0
      v.setInt16(44+i*2,(seed/4294967296-.5)*(10000+46000*Math.sin(i/n*8)**4),true)
    }
  }
  const report=processData(api,wav,input.step)
  if(input.channel>report.channels||input.channel<1)throw Error('Choose an available channel from 1 to '+report.channels)
  const selected=report.bins.filter(x=>x.channel===input.channel-1)
  const bars=[]
  let peak=0
  for(let x=0;x<840;x++){
    const first=Math.floor(x*selected.length/840),end=Math.ceil((x+1)*selected.length/840)
    let lo=32767,hi=-32768
    for(let i=first;i<end;i++){
      lo=Math.min(lo,selected[i].min)
      hi=Math.max(hi,selected[i].max)
    }
    peak=Math.max(peak,Math.abs(lo),Math.abs(hi))
    bars.push([x,95-hi/360,95-lo/360])
  }
  const rows=selected.slice(0,100).map(b=>({start_ms:+(1000*b.start/report.rate).toFixed(3),min:b.min,max:b.max,rms:+b.rms.toFixed(2),frames:b.count}))
  return {stats:{Channels:report.channels,Seconds:+(report.frames/report.rate).toFixed(3),Peak:peak},
    rows,picture:{width:840,height:190,bars},report,message:'Showing the first '+rows.length+' of '+selected.length+' windows on channel '+input.channel+'. JSON channel indices start at zero.'}
}
