export function processData(api,bytes,framesPerBin=1024){
  const step=Number(framesPerBin)
  if(!Number.isInteger(step)||step<1||step>0xffffffff)throw RangeError('Invalid window size')
  const data=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength)
  const tag=i=>String.fromCharCode(...bytes.subarray(i,i+4))
  const u32=i=>data.getUint32(i,true), u16=i=>data.getUint16(i,true)
  if(bytes.length<12||tag(0)!=='RIFF'||tag(8)!=='WAVE'||u32(4)!==bytes.length-8)throw Error('Invalid RIFF/WAVE header')
  let channels,rate,pcm
  for(let i=12;i<bytes.length;){
    if(i+8>bytes.length)throw Error('Short chunk header')
    const size=u32(i+4), start=i+8, end=start+size
    if(end+(size%2)>bytes.length)throw Error('Truncated chunk')
    if(tag(i)==='fmt '){
      if(channels||size<16||u16(start)!==1||u16(start+14)!==16)throw Error('Expected one PCM16 format')
      channels=u16(start+2)
      rate=u32(start+4)
      if(!rate||!channels||channels>64||u16(start+12)!==2*channels||u32(start+8)!==rate*channels*2)
        throw Error('Invalid sample layout')
    }else if(tag(i)==='data'){
      if(pcm||size%2)throw Error('Invalid PCM data')
      pcm=Int16Array.from({length:size/2},(_,j)=>data.getInt16(start+2*j,true))
    }
    i=end+(size%2)
  }
  if(!channels||!pcm?.length||pcm.length%channels)throw Error('Missing format or incomplete frames')
  const frames=pcm.length/channels
  if(Math.ceil(frames/step)*channels>250000)throw RangeError('Choose a larger bin size')
  const records=api.envelope(pcm,channels,step)
  return {rate,channels,frames,framesPerBin:step,bins:Array.from({length:records.length/4},(_,i)=>{
    const [min,max,energy,count]=records.subarray(4*i,4*i+4)
    return {channel:i%channels,start:Math.floor(i/channels)*step,min:Number(min),max:Number(max),
      energy:String(energy),count:Number(count),rms:Math.sqrt(Number(energy)/Number(count))}
  })}
}
