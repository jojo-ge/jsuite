// Cutting (or linking to) a project's integration branch.
//
// Two places do this — the button in the project header and the GitHub panel
// below it — and each has to see the other's result, so the action and the
// "reload the panel" signal live here rather than in either component.
export function useIntegrationBranch() {
  const toast = useToast()
  const { refresh: refreshTracker } = useTracker()

  // Id of the project whose branch is being cut right now ('' = none), so both
  // buttons can show the spinner on the same action.
  const creating = useState<string>('jticket-branch-creating', () => '')
  // Bumped whenever a branch is cut, adopted or unset. <ProjectGithub> watches
  // it and refetches — the header can change the branch without knowing the
  // panel exists.
  const revision = useState<number>('jticket-github-revision', () => 0)

  function invalidate() {
    revision.value++
  }

  /**
   * POST the integration-branch endpoint; toasts either way. Returns true on
   * success. `base` stacks the new branch on another build's integration
   * branch; omitted, it is cut from the default branch. `connect` also
   * dispatches the connect session that checks the branch out where the
   * codebase's worktree guide and the project's variables say; left
   * undefined, the server connects too — only false skips it — but for a
   * build with no slot in a codebase that has them, which takes one when its
   * run starts. `slot` keeps one for it now.
   */
  async function createBranch(projectId: string, branch?: string, base?: string, connect?: boolean, slot?: string): Promise<boolean> {
    creating.value = projectId
    try {
      const res = await $fetch<{ branch: string; base: string; created: boolean; pushed?: boolean; pushWhy?: string; connect?: { dispatched: boolean; why: string; agent: string | null } }>(
        `/api/projects/${projectId}/integration-branch`,
        { method: 'POST', body: { branch: branch?.trim() || undefined, base: base?.trim() || undefined, connect, slot: slot || undefined } },
      )
      const cutText = res.created
        ? res.pushed === false && res.pushWhy
          ? `Empty branch off ${res.base}, not pushed: ${res.pushWhy}.`
          : `Empty branch off ${res.base}, pushed to origin.`
        : 'The branch already existed — it is now this project’s.'
      const slotsWait = connect === undefined && !slot && !!res.connect && !res.connect.dispatched && !res.connect.why
      toast.add({
        title: res.created ? `Cut ${res.branch}` : `Adopted ${res.branch}`,
        description: res.connect?.dispatched
          ? `${cutText} Agent ${res.connect.agent} is connecting it to a worktree in herdr — the link shows on the card once it records it.`
          : slotsWait ? `${cutText} It takes a slot when its run starts.` : cutText,
        color: 'success',
        icon: 'i-lucide-git-branch',
      })
      // The cut stands either way; a connect that was wanted and didn't start says why.
      if (res.connect && !res.connect.dispatched && res.connect.why) {
        toast.add({
          title: 'Not connected to a worktree',
          description: `${res.connect.why.charAt(0).toUpperCase()}${res.connect.why.slice(1)}.`,
          color: 'warning',
          icon: 'i-lucide-git-fork',
        })
      }
      // The branch name now lives on the project, so the board's copy is stale.
      await refreshTracker()
      invalidate()
      return true
    } catch (err: any) {
      toast.add({
        title: 'Could not create the integration branch',
        description: branchErrorText(err),
        color: 'error',
        icon: 'i-lucide-triangle-alert',
      })
      return false
    } finally {
      creating.value = ''
    }
  }

  return { creating, revision, invalidate, createBranch }
}

// `message` before `statusMessage`: a route that throws createError({ message })
// — the whole review engine does — gets Nitro's generic "Server Error" as its
// statusMessage, while h3 copies a lone statusMessage into message. So message
// is the specific text either way.
export function branchErrorText(err: any): string {
  return String(err?.data?.message || err?.data?.statusMessage || err?.statusMessage || err?.message || err)
}
