// Typed-array adapter for the same Blood exports used by native callers.
export async function createPeakstride(source = new URL('./peakstride.wasm', import.meta.url)) {
  if (source instanceof URL || typeof source === 'string') {
    const response = await fetch(source)
    if (!response.ok) throw Error('Failed to load Peakstride: ' + response.status)
    source = await response.arrayBuffer()
  }
  const wasm = await WebAssembly.instantiate(source)
  const e = (wasm.instance ?? wasm).exports
  e.__wasm_call_ctors?.()

  function positive(n) {
    if (!Number.isSafeInteger(n) || n < 1 || n > 0xffffffff) throw RangeError('Expected a positive uint32')
    return n
  }

  // All slices start on aligned boundaries. Copy results before releasing the block.
  function call(inputs, Type, capacity, run) {
    const aligned = n => Math.ceil(n / 16) * 16
    const size = inputs.reduce((n, a) => n + aligned(a.byteLength), aligned(capacity * Type.BYTES_PER_ELEMENT))
    if (size > 128 * 1024 * 1024) throw RangeError('Browser adapter limit is 128 MiB per call')
    const bytes = Math.max(16, size)
    const base = e.blood_alloc(bytes, 16)
    if (!base) throw RangeError('Insufficient WebAssembly memory')
    try {
      let ptr = base
      const args = []
      for (const input of inputs) {
        new Uint8Array(e.memory.buffer, ptr, input.byteLength).set(
          new Uint8Array(input.buffer, input.byteOffset, input.byteLength))
        args.push(ptr, input.length)
        ptr += aligned(input.byteLength)
      }
      const length = run(args, ptr, capacity)
      if (length < 0 || length > capacity) throw RangeError('Invalid peakstride input')
      return new Type(e.memory.buffer, ptr, length).slice()
    } finally {
      e.blood_free(base, bytes)
    }
  }

  function process(input, channels, step, stride, kernel) {
    positive(channels)
    positive(step)
    const frames = input.length / (stride * channels)
    if (!Number.isInteger(frames) || channels > 64) throw RangeError('Invalid channel layout')
    if (frames === 0) return new BigInt64Array()
    const bins = Math.ceil(frames / step)
    return call([input], BigInt64Array, bins * channels * 4, (args, dst, cap) =>
      kernel(...args, channels, step, dst, cap) === bins ? cap : -1)
  }
  return {
    envelope(pcm, channels, framesPerBin) {
      if (!(pcm instanceof Int16Array)) throw TypeError('Expected Int16Array')
      return process(pcm, channels, framesPerBin, 1, e.ps_envelope)
    },
    stream(channels, framesPerBin) {
      positive(channels)
      positive(framesPerBin)
      const width=channels*framesPerBin
      if(channels>64||width>16777216)throw RangeError('Invalid channel or bin size')
      let tail=new Int16Array(), closed=false
      const summarize=pcm=>process(pcm,channels,framesPerBin,1,e.ps_envelope)
      return {
        push(chunk){
          if(closed)throw Error('Stream finished')
          if(!(chunk instanceof Int16Array)||chunk.length%channels)throw TypeError('Use complete PCM frames')
          if(chunk.length+tail.length>33554432)throw RangeError('Chunk plus tail exceeds 64 MiB')
          const buffer=new Int16Array(tail.length+chunk.length)
          buffer.set(tail)
          buffer.set(chunk,tail.length)
          const stop=buffer.length-buffer.length%width
          const records=summarize(buffer.subarray(0,stop))
          tail=buffer.slice(stop)
          return records
        },
        finish(){
          if(closed)return new BigInt64Array()
          const records=summarize(tail)
          tail=new Int16Array()
          closed=true
          return records
        },
        reset(){tail=new Int16Array();closed=false}
      }
    },
    reduce(records, channels, factor) {
      if (!(records instanceof BigInt64Array)) throw TypeError('Expected BigInt64Array')
      return process(records, channels, factor, 4, e.ps_reduce)
    }
  }
}

// The caller supplies a File or Blob. Only the header and visible bins are read.
export async function viewport(file,{start=0,end,pixels=1024,signal}={}){
  if(!file||typeof file.slice!=='function'||!Number.isSafeInteger(file.size)||file.size<24)
    throw TypeError('Expected a Peakstride index file')
  async function slice(offset,length){
    signal?.throwIfAborted()
    const buf=await file.slice(offset,offset+length).arrayBuffer()
    signal?.throwIfAborted()
    if(buf.byteLength!==length)throw RangeError('Truncated waveform index')
    return new DataView(buf)
  }
  const header=await slice(0,24)
  if(new TextDecoder().decode(new Uint8Array(header.buffer,0,8))!=='PEAKIDX1')throw Error('Invalid waveform header')
  const [frames,channels,step,levels]=[8,12,16,20].map(i=>header.getUint32(i,true))
  if(!frames||frames>2147483647||!channels||channels>64||!step||step>2147483647||!levels||levels>32)
    throw RangeError('Invalid waveform layout')
  if(end===undefined)end=frames
  if(![start,end,pixels].every(Number.isSafeInteger)||start<0||end<=start||end>frames||pixels<1||pixels>16384)
    throw RangeError('Invalid visible range')
  let offset=24,selected
  for(let level=0;level<levels;level++){
    const stride=step*2**level,count=Math.ceil(frames/stride)
    if((count===1)!==(level===levels-1))throw RangeError('Invalid level count')
    if(!level||stride*pixels<=end-start)selected={offset,stride,level}
    offset+=count*channels*32
  }
  if(offset!==file.size||offset>134217728)throw RangeError('Invalid index size')
  const {stride,level}=selected
  const first=Math.floor(start/stride),last=Math.ceil(end/stride)
  const bytes=(last-first)*channels*32
  const view=await slice(selected.offset+first*channels*32,bytes)
  const records=new BigInt64Array(bytes/8)
  for(let i=0;i<records.length;i++)records[i]=view.getBigInt64(i*8,true)
  return {records,frames,channels,level,step:stride,firstFrame:first*stride,endFrame:Math.min(frames,last*stride)}
}
