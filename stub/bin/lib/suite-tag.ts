/**
 * The container half of stopping a hung suite.
 *
 * A suite runs its work in the `app` container through `docker compose exec`.
 * Killing the docker client on the host leaves that work running: a process
 * started that way stays in `docker top` after SIGTERM and after SIGKILL to the
 * client. A hung vitest would stay too, with its workers and its database
 * connections, beside the next run.
 *
 * So the runner gives each watched run a tag in the app's suite tag variable
 * (`suiteTagVarFor`), `appExecArgs` hands the tag to every process it starts in
 * the container, and `killTaggedInApp` ends the processes that carry it. The tag
 * is random, so a filtered run that another session has in the same container is
 * never touched.
 */
import type { StackContext } from './docker.js'
import type { DockerRun } from './stack.js'
import { composePrefix, suiteTagVarFor } from './docker.js'
import { runDocker } from './stack.js'

/**
 * POSIX sh, for the image's busybox. `$1` is the tag variable and `$2` the tag.
 * It reads each process's environment from `/proc`, sends SIGKILL to the ones
 * that carry the tag, and looks again until a pass finds none, because a worker
 * can fork while a pass runs. It prints how many processes it killed. The tag
 * arrives as an argument, so the shell itself does not carry it.
 */
export const KILL_TAGGED_SCRIPT = `
tag="$1=$2"
seen=" "
pass=0
while [ "$pass" -lt 5 ]; do
  pass=$((pass + 1))
  hit=0
  for dir in /proc/[0-9]*; do
    pid=\${dir#/proc/}
    [ "$pid" = "$$" ] && continue
    { tr '\\0' '\\n' < "$dir/environ"; } 2>/dev/null | grep -qxF "$tag" || continue
    kill -9 "$pid" 2>/dev/null && hit=1
    case "$seen" in *" $pid "*) ;; *) seen="$seen$pid " ;; esac
  done
  [ "$hit" -eq 0 ] && break
  sleep 0.2
done
set -- $seen
echo "$#"
`

/**
 * End every process in the stack's `app` container that carries `tag`. Returns how
 * many it killed, or null when docker could not run the scan (the container is
 * down, say), which the caller reports.
 */
export function killTaggedInApp(ctx: Pick<StackContext, 'app' | 'compose' | 'projectDir'>, tag: string, run: DockerRun = runDocker): number | null {
  const result = run([...composePrefix(ctx), 'exec', '-T', 'app', 'sh', '-c', KILL_TAGGED_SCRIPT, 'sh', suiteTagVarFor(ctx.app.name), tag], ctx.projectDir)
  const count = Number.parseInt(result.stdout.trim(), 10)
  return result.status === 0 && Number.isInteger(count) ? count : null
}
