import { Empty, Heading, Panel } from '../../layouts/application'

export type AuthorizedOAuthApplication={id:string;name:string;created_at:number}

export function AuthorizedApplicationsIndex({applications}:{applications:AuthorizedOAuthApplication[]}) {
  return <>
    <Heading title="Authorized applications" />
    <Panel>{applications.length?<div class="overflow-x-auto"><table class="table">
      <thead><tr><th>Application</th><th>Authorized</th><th></th></tr></thead>
      <tbody>{applications.map((application)=><tr>
        <td>{application.name}</td>
        <td>{new Date(application.created_at*1000).toLocaleDateString('en-US',{year:'numeric',month:'long',day:'numeric'})}</td>
        <td><a class="link text-red-600" href={'/oauth/authorized_applications/'+application.id} data-turbo-method="delete"
          data-turbo-confirm="Revoke this application's access?">Revoke</a></td>
      </tr>)}</tbody></table></div>:<Empty>No authorized applications.</Empty>}</Panel>
  </>
}
