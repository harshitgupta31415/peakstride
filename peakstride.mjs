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

    silence(channels,step,{threshold=0,minimum=1}={}){
      if(!Number.isFinite(threshold)||threshold<0||threshold>32768||
         !Number.isSafeInteger(minimum)||minimum<1)throw RangeError('Invalid silence policy')
      const reducer=this.stream(channels,step)
      let position=0,start=null,finished=false
      function scan(records,eof){
        const spans=[]
        function close(){
          if(start!==null&&position-start>=minimum)spans.push({start,end:position})
          start=null
        }
        for(let i=0;i<records.length;i+=4*channels){
          const count=Number(records[i+3])
          let quiet=true
          for(let j=0;j<channels;j++){
            const p=i+4*j
            if(Number(records[p+2])>threshold*threshold*count)quiet=false
          }
          if(quiet){if(start===null)start=position}
          else close()
          if(!Number.isSafeInteger(position+count))throw RangeError('Frame count overflow')
          position+=count
        }
        if(eof)close()
        return spans
      }
      return {
        push(chunk){if(finished)throw Error('Detector finished');return scan(reducer.push(chunk),false)},
        finish(){if(finished)return [];finished=true;return scan(reducer.finish(),true)},
        reset(){position=0;start=null;finished=false;reducer.reset()}
      }
    },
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

// Cache only validated response bytes. Callers get independent record arrays.
const cacheStates = new WeakMap()

export function createViewportCache(maxBytes = 8 * 1024 * 1024) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > 134217728)
    throw new RangeError('Cache size must be 1 to 134217728 bytes')
  const state = {maxBytes, bytes: 0, blocks: new Set(), epoch: 0}
  const cache = Object.freeze({
    get bytes() { return state.bytes },
    maxBytes,
    clear() {
      state.blocks.clear()
      state.bytes = 0
      state.epoch++
    }
  })
  cacheStates.set(cache, state)
  return cache
}

function discard(state, block) {
  if (state.blocks.delete(block)) state.bytes -= block.data.byteLength
}

async function cachedRange(state, url, tag, size, start, end, read, signal) {
  const hits = []
  for (const block of state.blocks) {
    if (block.url !== url) continue
    if (block.tag !== tag || block.size !== size) {
      discard(state, block)
      state.epoch++
    } else if (block.start < end && start < block.end) {
      hits.push(block)
    }
  }
  const epoch = state.epoch
  hits.sort((a, b) => a.start - b.start)

  // Trim a contiguous prefix and suffix. Coalesce interior holes so a pan
  // still needs at most one data request even with heavily fragmented hits.
  let first = start, last = end
  for (const block of hits) {
    if (block.start > first) break
    first = Math.max(first, block.end)
  }
  for (let i = hits.length - 1; i >= 0; --i) {
    if (hits[i].end < last) break
    last = Math.min(last, hits[i].start)
  }
  const fresh = first < last ? new Uint8Array(await read(first, last)) : null
  signal?.throwIfAborted()
  // A cold read already owns an exact-size buffer. The decoder copies it.
  const result = hits.length ? new Uint8Array(end - start) : fresh
  for (const block of hits) {
    const a = Math.max(block.start, start), b = Math.min(block.end, end)
    result.set(block.data.subarray(a - block.start, b - block.start), a - start)
    if (state.blocks.delete(block)) state.blocks.add(block)
  }
  if (fresh && hits.length) result.set(fresh, first - start)

  // A concurrent viewport may have cleared the cache or seen a newer file.
  if (fresh && fresh.byteLength <= state.maxBytes && epoch === state.epoch) {
    for (const block of state.blocks) {
      if (block.url !== url) continue
      if (block.tag !== tag || block.size !== size) return result.buffer
      if (first <= block.start && block.end <= last) discard(state, block)
    }
    // Bound entry metadata as well as the raw byte payload.
    while (state.bytes + fresh.byteLength > state.maxBytes || state.blocks.size >= 512)
      discard(state, state.blocks.values().next().value)
    state.blocks.add({url, tag, size, start:first, end:last, data:fresh})
    state.bytes += fresh.byteLength
  }
  return result.buffer
}

// Use a strong ETag so a viewport never combines two generations of an index.
export async function remoteViewport(url,{fetch:request=globalThis.fetch,signal,maxBytes=8388608,cache,...options}={}){
  const state=cacheStates.get(cache)
  if(cache!==undefined&&!state)throw TypeError('Use createViewportCache()')
  const target=new URL(url)
  if(!['https:','http:'].includes(target.protocol)||target.username||target.password)
    throw TypeError('Use an HTTP(S) index URL without credentials')
  if(!Number.isSafeInteger(maxBytes)||maxBytes<24||maxBytes>134217728)throw RangeError('Invalid byte budget')
  let size,version,remaining=maxBytes
  async function range(first,end){
    signal?.throwIfAborted()
    const length=end-first
    if(length>remaining)throw RangeError('Viewport exceeds byte budget')
    const headers={Range:'bytes='+first+'-'+(end-1)}
    if(version)headers['If-Match']=version
    const response=await request(target.href,{headers,credentials:'omit',redirect:'error',signal})
    const tag=response.headers.get('etag'),encoding=response.headers.get('content-encoding')
    const parts=/^bytes (\d+)-(\d+)\/(\d+)$/.exec(response.headers.get('content-range')||'')
    const declared=response.headers.get('content-length')
    if(response.status!==206||!response.body||!parts||+parts[1]!==first||+parts[2]!==end-1||
       +parts[3]<end||+parts[3]>134217728||(size!==undefined&&+parts[3]!==size)||
       !tag||!/^"[^"]*"$/.test(tag)||(version!==undefined&&version!==tag)||
       (encoding&&encoding!=='identity')||(declared!==null&&Number(declared)!==length)){
      await response.body?.cancel()
      throw Error('Expected an exact identity-encoded range with a stable strong ETag')
    }
    version=tag
    size=+parts[3]
    remaining-=length
    const reader=response.body.getReader(),result=new Uint8Array(length)
    let at=0
    try{
      for(;;){
        signal?.throwIfAborted()
        const {value,done}=await reader.read()
        if(done)break
        if(value.byteLength>length-at)throw Error('Oversized range response')
        result.set(value,at)
        at+=value.byteLength
      }
      if(at!==length)throw Error('Truncated range response')
      return result.buffer
    }catch(error){
      await reader.cancel().catch(()=>{})
      throw error
    }finally{reader.releaseLock()}
  }
  const header=await range(0,24)
  function bins(start,end){
    // Preserve the per-view budget even when all bins are already cached.
    if(end-start>remaining)throw RangeError('Viewport exceeds byte budget')
    return state ? cachedRange(state,target.href,version,size,start,end,range,signal) : range(start,end)
  }
  return viewport({size,slice(start,end){
    return {arrayBuffer:()=>start===0&&end===24?header:bins(start,end)}
  }},{...options,signal})
}
