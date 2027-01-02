// PROTOTYPE. Two soft notes when Claude is done. A browser plays nothing until you have clicked or typed on the page once.
let ctx: AudioContext | undefined
const ready = ref(false)
function unlock() {
  ctx ??= new AudioContext()
  void ctx.resume().then(() => { ready.value = ctx!.state === 'running' })
}
function play() {
  if (!ctx || ctx.state !== 'running') return
  for (const [hz, after] of [[659, 0], [988, 0.16]] as const) {
    const at = ctx.currentTime + after
    const tone = new OscillatorNode(ctx, { frequency: hz })
    const gain = new GainNode(ctx, { gain: 0 })
    gain.gain.linearRampToValueAtTime(0.25, at + 0.02)
    gain.gain.exponentialRampToValueAtTime(0.001, at + 0.7)
    tone.connect(gain).connect(ctx.destination)
    tone.start(at)
    tone.stop(at + 0.75)
  }
}
export function useDoneSound() {
  const on = ['pointerdown', 'keydown'] as const
  onMounted(() => on.forEach((e) => window.addEventListener(e, unlock, true)))
  onUnmounted(() => on.forEach((e) => window.removeEventListener(e, unlock, true)))
  return { play, ready }
}
