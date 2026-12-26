// test/setup/auto-unmount.ts: every wrapper unmounts after its case, and a
// wrapper a case unmounted itself is not unmounted again.
//
// The setup file's hook runs after the case, so each count is read in the case
// that follows. vitest runs a file's cases in order.
import type { App } from 'vue'
import { mountSuspended } from '@nuxt/test-utils/runtime'
import { mount } from '@vue/test-utils'
import { describe, expect, it } from 'vitest'
import { defineComponent, h, onUnmounted } from 'vue'

const counts = { cleanups: 0, unmounts: 0 }

const Child = defineComponent({
  name: 'ProbeChild',
  setup: () => () => h('span', 'child'),
})

const Probe = defineComponent({
  setup() {
    onUnmounted(() => {
      counts.unmounts += 1
    })
    return () => h('div', { class: 'probe' }, [h(Child)])
  },
})

/** Counts the app's `onUnmount` cleanups, which run on every `app.unmount()`. */
const cleanupCounter = {
  install(app: App) {
    app.onUnmount(() => {
      counts.cleanups += 1
    })
  },
}

function reset() {
  counts.cleanups = 0
  counts.unmounts = 0
}

describe('auto-unmount', () => {
  it('leaves a wrapper mounted for the after-case hook', () => {
    reset()
    const wrapper = mount(Probe, { global: { plugins: [cleanupCounter] } })
    expect(wrapper.find('.probe').exists()).toBe(true)
  })

  it('unmounted that wrapper once after its case', () => {
    expect(counts).toEqual({ cleanups: 1, unmounts: 1 })
  })

  it('unmounts a wrapper mid-case', () => {
    reset()
    const wrapper = mount(Probe, { global: { plugins: [cleanupCounter] } })
    wrapper.unmount()
    wrapper.unmount()
    expect(counts).toEqual({ cleanups: 1, unmounts: 1 })
  })

  it('did not unmount the mid-case wrapper again after its case', () => {
    expect(counts).toEqual({ cleanups: 1, unmounts: 1 })
  })

  it('unmounts a mountSuspended wrapper mid-case', async () => {
    reset()
    const wrapper = await mountSuspended(Probe, { global: { plugins: [cleanupCounter] } })
    wrapper.unmount()
    expect(counts).toEqual({ cleanups: 1, unmounts: 1 })
  })

  it('did not unmount the mountSuspended wrapper again after its case', () => {
    expect(counts).toEqual({ cleanups: 1, unmounts: 1 })
  })

  it('still refuses to unmount a child wrapper', () => {
    const wrapper = mount(Probe)
    expect(() => wrapper.findComponent(Child).unmount())
      .toThrow('wrapper.unmount() can only be called by the root wrapper')
  })
})
