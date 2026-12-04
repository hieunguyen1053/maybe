import type { ImpersonationContext, User } from '../../../config/worker_types'
import { Select } from '../layouts/application'

export function ImpersonationBanners({ trueUser, state }: { trueUser:User; state?:ImpersonationContext }) {
  if (!state) return null
  return <>
    {trueUser.role==='owner'&&<OwnerBanner state={state} />}
    {trueUser.role==='member'&&state.approval&&<MemberBanner state={state} />}
  </>
}

function OwnerBanner({ state }: { state:ImpersonationContext }) {
  return <div class="sticky top-0 z-50 flex flex-wrap items-center justify-between gap-3 bg-black px-4 py-3 font-mono text-white">
    <span class="rounded bg-red-600 px-3 py-2 text-xs font-semibold uppercase">Owner access</span>
    {state.active ? <div class="flex flex-wrap items-center gap-3">
      <p class="text-sm">Viewing as <span class="font-semibold text-red-300">{state.active.email}</span></p>
      <form method="post" action="/impersonation_sessions/leave">
        <input type="hidden" name="_method" value="delete" />
        <button class="rounded bg-red-600 px-3 py-1.5 text-sm">Leave</button>
      </form>
      <form method="post" action={`/impersonation_sessions/${state.active.id}/complete`}>
        <input type="hidden" name="_method" value="put" />
        <button class="rounded bg-red-600 px-3 py-1.5 text-sm">Terminate</button>
      </form>
    </div> : <div class="flex flex-wrap items-end gap-4">
      {state.joinable.length>0&&<form method="post" action="/impersonation_sessions/join" class="flex items-end gap-2">
        <Select name="impersonation_session_id" label="Join a session" placeholder="Select member"
          options={state.joinable.map(({id,name,email})=>({value:id,label:`${email} (${name})`}))} required />
        <button class="rounded bg-red-600 px-3 py-2 text-sm">Join</button>
      </form>}
      {state.members.length>0&&<form method="post" action="/impersonation_sessions" class="flex items-end gap-2">
        <Select name="impersonation_session[impersonated_id]" label="Request member access" placeholder="Select member"
          options={state.members.map(({id,name,email})=>({value:id,label:`${name} · ${email}`}))} required />
        <button class="rounded bg-red-600 px-3 py-2 text-sm">Request</button>
      </form>}
    </div>}
  </div>
}

function MemberBanner({ state }: { state:ImpersonationContext }) {
  const session=state.approval!
  return <div class="sticky top-0 z-50 flex flex-wrap items-center justify-between gap-3 bg-black px-4 py-3 font-mono text-white">
    <span class="rounded bg-red-600 px-3 py-2 text-xs font-semibold uppercase">Access {session.status==='pending'?'request':'session'}</span>
    {session.status==='pending' ? <div class="flex flex-wrap items-center gap-3">
      <p class="max-w-3xl text-right text-xs">The household owner requested access to your account. Activity during an approved session is logged.</p>
      <form method="post" action={`/impersonation_sessions/${session.id}/approve`}>
        <input type="hidden" name="_method" value="put" /><button class="rounded bg-green-600 px-3 py-1.5 text-sm">Approve</button>
      </form>
      <form method="post" action={`/impersonation_sessions/${session.id}/reject`}>
        <input type="hidden" name="_method" value="put" /><button class="rounded bg-red-600 px-3 py-1.5 text-sm">Reject</button>
      </form>
    </div> : <div class="flex flex-wrap items-center gap-3">
      <p class="max-w-3xl text-right text-xs">The household owner is currently viewing your data. You may end the session at any time.</p>
      <form method="post" action={`/impersonation_sessions/${session.id}/complete`}>
        <input type="hidden" name="_method" value="put" /><button class="rounded bg-blue-600 px-3 py-1.5 text-sm">End session</button>
      </form>
    </div>}
  </div>
}
