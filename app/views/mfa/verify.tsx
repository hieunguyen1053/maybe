import { Brand, Document, Notice } from '../layouts/application'

export function VerifyMfa({ notice, nonce }: { notice?: string; nonce?: string }) {
  return <Document title="Two-factor authentication" nonce={nonce}>
    <div class="flex flex-col h-full px-6 py-12 bg-surface"><div class="grow flex flex-col justify-center">
      <div class="sm:mx-auto sm:w-full sm:max-w-md"><div class="flex justify-center mt-2 md:mb-6">
        <Brand classes="w-16 h-16 mb-6 text-3xl" /></div>
        <h2 class="text-3xl font-medium text-primary text-center">Two-factor authentication</h2>
        <p class="text-center text-sm text-secondary mt-2">Enter the code from your authenticator app or a backup code.</p></div>
      <div class="mt-8 sm:mx-auto sm:w-full sm:max-w-lg">
        <Notice message={notice} error />
        <form action="/mfa/verify" method="post" data-turbo="false" class="space-y-4 mt-4 md:mt-0">
          <div class="form-field"><label for="code" class="form-field__label">Verification code</label>
            <input class="form-field__input" id="code" name="code" required autofocus autocomplete="one-time-code" /></div>
          <input type="submit" class="form-field__submit" value="Verify" />
        </form>
      </div>
    </div></div>
  </Document>
}
