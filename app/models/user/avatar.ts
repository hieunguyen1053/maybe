import { InputError, sql } from '../application_record'

export const avatarLimit = 10 * 1024 * 1024
const smallAvatarLimit = 307200
const avatarChunkSize = 1_500_000
export type Avatar = {mime:string;contents:ArrayBuffer}

export function avatarData(contents:ArrayBuffer,mime:string):Avatar {
  if (contents.byteLength>avatarLimit) throw new InputError('Image must be 10 MB or smaller.',422)
  const data = new Uint8Array(contents)
  const signature = (bytes:number[],offset=0)=>bytes.every((byte,index)=>data[index+offset]===byte)
  const valid = mime==='image/jpeg' ? signature([255,216,255])
    : mime==='image/png' && signature([137,80,78,71,13,10,26,10])
  if (!valid) throw new InputError('Choose a JPEG or PNG image.')
  return {mime,contents}
}

export function saveAvatar(db:D1Database,id:string,avatar:Avatar) {
  const data=new Uint8Array(avatar.contents)
  const chunked=data.byteLength>smallAvatarLimit
  const storedContents=chunked?new Uint8Array(0):data
  const chunks:D1PreparedStatement[]=[]
  if (chunked) for(let offset=0,sequence=0;offset<data.byteLength;offset+=avatarChunkSize,sequence++)
    chunks.push(sql(db,'INSERT INTO avatar_chunks(user_id,sequence,contents) VALUES (?,?,?)',id,sequence,data.slice(offset,offset+avatarChunkSize)))
  return [
    sql(db,'DELETE FROM avatar_chunks WHERE user_id=?',id),
    sql(db,`INSERT INTO avatars(user_id,mime,contents) VALUES (?,?,?)
      ON CONFLICT(user_id) DO UPDATE SET mime=excluded.mime,contents=excluded.contents`,id,avatar.mime,storedContents),
    ...chunks,
  ]
}
