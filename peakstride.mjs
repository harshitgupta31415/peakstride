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
