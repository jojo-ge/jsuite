// Unmounts every wrapper `mountSuspended` or `mount` made, after each
// nuxt-project test. A wrapper left mounted still reads shared state (a spec's
// module-level mock refs, anything kept on the device), so each later case
// re-rendered every component the earlier cases left behind and the file slowed
// case by case: 67 ms a case grew to 822 ms.
//
// It runs once per file: `enableAutoUnmount` throws when a module graph calls it
// twice, so no spec calls it itself. vitest runs `afterEach` hooks
// last-registered first, so this one runs after the spec's own hooks. A spec
// therefore never clears `document.body` in its `afterEach`: that detaches the
// teleported nodes of a live app, and the unmount after it walks a fragment
// whose anchors share no parent.
//
// A root wrapper unmounts once. A spec may unmount a wrapper mid-case (to test
// teardown, or to remount fresh), and test-utils keeps it on the list it
// unmounts after the case. Vue 3.5 does not warn on that second `app.unmount()`
// (its `isMounted` flag never resets), but it does run the app's `onUnmount`
// cleanups again. So the plugin below makes every later `unmount()` on a root
// wrapper a no-op. A child wrapper keeps test-utils' own `unmount`, which
// throws.
import { config, enableAutoUnmount, VueWrapper } from '@vue/test-utils'
import { afterEach } from 'vitest'

config.plugins.VueWrapper.install((wrapper) => {
  let unmounted = false
  return {
    unmount() {
      if (unmounted)
        return
      VueWrapper.prototype.unmount.call(wrapper)
      unmounted = true
    },
  }
})

enableAutoUnmount(afterEach)
