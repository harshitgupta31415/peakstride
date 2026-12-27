import {createPeakstride} from './peakstride.mjs'
const get = id => document.getElementById(id)
const ctx = document.querySelector('.figure canvas').getContext('2d')
const sample = Int16Array.from({length:8192},(_,i) =>
  i===2048 ? -32768 : Math.round(28500*Math.sin(i/26)*Math.exp(-Math.abs(i-2048)/1230)))
const noise = Int16Array.from(sample,(_,i)=>((i*193*i+7*i)%3701)-1850)
const impulse = new Int16Array(sample.length)
impulse[4095] = -32768
const inputs = [sample,noise,new Int16Array(sample.length),impulse]
try {
  const lib = await createPeakstride()
  const raw = inputs.map(a=>lib.envelope(a,1,8))
  function paint() {
    const factor = 2**Number(get('amount').value)
    const result = lib.reduce(raw[get('signal').selectedIndex],1,factor)
    const bins = result.length/4
    ctx.clearRect(0,0,1080,360)
    ctx.fillStyle='#7a3a33'
    for(const y of [20,100,180,260,340])ctx.fillRect(0,y,1080,1)
    const gradient=ctx.createLinearGradient(0,0,1080,0)
    gradient.addColorStop(0,'#ff5034')
    gradient.addColorStop(0.35,'#ffb37b')
    gradient.addColorStop(1,'#f83f36')
    ctx.fillStyle=gradient
    let peak=0,energy=0n,count=0n
    for(let i=0;i<bins;i++) {
      const lo=Number(result[i*4]),hi=Number(result[i*4+1])
      peak=Math.max(peak,Math.abs(lo),Math.abs(hi))
      energy+=result[i*4+2]
      count+=result[i*4+3]
      ctx.fillRect(i*1080/bins,180-hi/205,Math.max(1,1080/bins-2),Math.max(2,(hi-lo)/205))
    }
    get('value').textContent=8*factor
    get('m0').textContent=bins
    get('m1').textContent=peak
    get('m2').textContent=Math.sqrt(Number(energy)/Number(count)).toFixed(1)
    get('status').textContent='8,192 synthetic mono PCM16 samples. Each bar spans its lowest to highest value. Peak and RMS use raw sample units.'
  }
  for(const el of [get('amount'),get('signal')]) { el.disabled=false; el.oninput=paint }
  paint()
} catch {
  get('status').textContent='The module could not load. Serve the web directory over HTTP and reload.'
}
