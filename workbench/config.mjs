export const config={
  "slug": "peakstride",
  "fields": [
    {
      "id": "audio",
      "kind": "wav",
      "label": "PCM16 recording"
    },
    {
      "id": "step",
      "label": "Frames per window",
      "value": 256,
      "kind": "number",
      "min": 1,
      "max": 1000000,
      "step": 1
    },
    {
      "id": "channel",
      "label": "Preview channel · first channel is 1",
      "value": 1,
      "kind": "number",
      "min": 1,
      "max": 64,
      "step": 1
    }
  ]
}
