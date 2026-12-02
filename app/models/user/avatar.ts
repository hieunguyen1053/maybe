import { InputError, sql } from '../application_record'

export const avatarLimit = 307200
export type Avatar = {mime:string;contents:ArrayBuffer}

export function avatarData(contents:ArrayBuffer,mime:string):Avatar {
  if (contents.byteLength>avatarLimit) throw new InputError('Image must be smaller than 300 KB.',413)
  const data = new Uint8Array(contents)
  const signature = (bytes:number[],offset=0)=>bytes.every((byte,index)=>data[index+offset]===byte)
  const valid = mime==='image/jpeg' ? signature([255,216,255])
    : mime==='image/png' ? signature([137,80,78,71,13,10,26,10])
    : mime==='image/webp' && signature([82,73,70,70]) && signature([87,69,66,80],8)
  if (!valid) throw new InputError('Choose a JPEG, PNG, or WebP image.')
  return {mime,contents}
}

export function saveAvatar(db:D1Database,id:string,avatar:Avatar) {
  return sql(db,`INSERT INTO avatars(user_id,mime,contents) VALUES (?,?,?)
    ON CONFLICT(user_id) DO UPDATE SET mime=excluded.mime,contents=excluded.contents`,id,avatar.mime,avatar.contents)
}
