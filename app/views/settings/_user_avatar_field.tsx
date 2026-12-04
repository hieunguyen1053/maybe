import { Icon } from '../../components/DS/buttonish'

export function UserAvatarField({id,attached}:{id:string;attached:boolean}) {
  return <div class="flex flex-col items-center gap-4 mb-6" data-controller="profile-image-preview">
    <div class="relative">
      <button type="button" aria-label="Remove photo" data-profile-image-preview-target="clearBtn"
        data-action="click->profile-image-preview#clearFileInput"
        class={`${attached?'':'hidden '}z-10 absolute bottom-0 right-0 w-8 h-8 rounded-full flex justify-center items-center bg-container border border-secondary`}>
        <Icon name="x" size="sm" />
      </button>
      <div class="flex justify-center items-center bg-surface-inset size-24 rounded-full border-primary border border-dashed overflow-hidden">
        <div data-profile-image-preview-target="previewImage" class="hidden w-full h-full">
          <img alt="Selected profile photo" class="w-full h-full object-cover" />
        </div>
        <div data-profile-image-preview-target="placeholderImage" class={attached?'hidden':''}><Icon name="image-plus" size="lg" /></div>
        <div data-profile-image-preview-target="attachedImage" class={attached?'w-full h-full':'hidden w-full h-full'}>
          {attached&&<img src={`/settings/avatar/${id}`} alt="Profile photo" class="w-full h-full object-cover" />}
        </div>
      </div>
    </div>
    <div class="text-center">
      <input type="hidden" name="user[delete_profile_image]" value="0" data-profile-image-preview-target="deleteProfileImage" />
      <label for="user_profile_image" class="px-3 py-2 rounded-lg text-sm hover:bg-surface-hover border border-secondary inline-flex items-center gap-2 cursor-pointer">
        <span data-profile-image-preview-target="cameraIcon"><Icon name="camera" /></span>
        <span data-profile-image-preview-target="uploadText">Upload photo <span class="text-secondary">(optional)</span></span>
        <span data-profile-image-preview-target="changeText" class="hidden" aria-hidden="true">Change photo</span>
      </label>
      <p class="mt-2 text-xs text-secondary">JPG or PNG.</p>
      <input type="file" name="user[profile_image]" id="user_profile_image" accept="image/png,image/jpeg"
        class="sr-only" data-profile-image-preview-target="input" data-action="change->profile-image-preview#showFileInputPreview" />
    </div>
  </div>
}
