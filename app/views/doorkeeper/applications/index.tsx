import { Buttonish } from '../../../components/DS/buttonish'
import { Empty, Heading, Panel } from '../../layouts/application'

export type OAuthApplication = { id:string; name:string; redirect_uri:string; scope:string; confidential:number }

export function ApplicationsIndex({ applications }: { applications:OAuthApplication[] }) {
  return <>
    <Heading title="Your applications"><Buttonish href="/oauth/applications/new">New Application</Buttonish></Heading>
    <Panel>{applications.length ? <div class="overflow-x-auto"><table class="table">
      <thead><tr><th>Name</th><th>Redirect URI</th><th>Confidential</th><th>Actions</th></tr></thead>
      <tbody>{applications.map((application)=><tr>
        <td><a class="link" href={'/oauth/applications/'+application.id}>{application.name}</a></td>
        <td class="whitespace-pre-line">{application.redirect_uri}</td>
        <td>{application.confidential?'Yes':'No'}</td>
        <td><div class="flex gap-2"><a class="link" href={'/oauth/applications/'+application.id+'/edit'}>Edit</a>
          <a class="link text-red-600 theme-dark:text-red-400" href={'/oauth/applications/'+application.id} data-turbo-method="delete"
            data-turbo-confirm="Delete this OAuth application?">Delete</a></div></td>
      </tr>)}</tbody></table></div> : <Empty>No OAuth applications have been registered.</Empty>}</Panel>
  </>
}
