// PROTOTYPE — throwaway. One handler for the connected workshop: server/utils/workshopTrial.ts.
import { beginWorkshop, checkWorkshop, checkedWorkshop, checkerBrief, copyNoteWorkshop, dropWorkshop, editWorkshop, glossaryWorkshop, holdWorkshop, noteWorkshop, raiseWorkshop, wordsWorkshop } from '../../../utils/workshopTrial'
export default defineEventHandler(async (event) => {
  assertWorkshop()
  const path = getRouterParam(event, 'path') ?? ''
  const call = `${event.method} ${path}`.trim()
  // JSON only: another site's page can't post that without asking first.
  if (event.method !== 'GET' && !String(getHeader(event, 'content-type') ?? '').startsWith('application/json')) throw createError({ statusCode: 415, statusMessage: 'send JSON' })
  const body = event.method === 'GET' ? {} : ((await readBody(event)) ?? {})
  const file = String(getQuery(event).path ?? '')
  switch (call) {
    case 'GET': return workshopView()
    case 'GET brief': setHeader(event, 'content-type', 'text/markdown; charset=utf-8'); return workshopBrief(await workshopView())
    case 'GET message': setHeader(event, 'content-type', 'text/plain; charset=utf-8'); return workshopMessage(String(getQuery(event).id ?? ''))
    case 'GET files': return workshopFiles()
    case 'GET file': return workshopFile(file)
    case 'GET terminal': return showTerminal()
    case 'PUT file': await writeWorkshop(String(body.path ?? ''), body.text); break
    case 'PUT board': return putBoard(body)
    case 'POST say': await sayWorkshop(body.text); break
    case 'POST start': await startWorkshop(); break
    case 'POST send': await sendWorkshop(body); break
    case 'GET checker': setHeader(event, 'content-type', 'text/markdown; charset=utf-8'); return checkerBrief()
    case 'POST begin': await beginWorkshop(); break
    case 'POST glossary': await glossaryWorkshop(body.terms); break
    case 'POST note': await noteWorkshop(body); break
    case 'POST copy-note': await copyNoteWorkshop(body); break
    case 'POST hold': await holdWorkshop(body); break
    case 'POST edit': await editWorkshop(body); break
    case 'POST drop': await dropWorkshop(body); break
    case 'POST check': await checkWorkshop(body); break
    case 'POST checked': return checkedWorkshop(body)
    case 'POST raise': await raiseWorkshop(body); break
    case 'POST words': await wordsWorkshop(body.lines); break
    case 'POST step': await stepWorkshop(body.step); break
    case 'POST undo': await undoWorkshop(); break
    case 'POST reset': await resetWorkshop(); break
    default: throw createError({ statusCode: 404, statusMessage: `no ${call}` })
  }
  return { ok: true }
})
