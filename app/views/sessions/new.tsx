import { Brand, Document, Notice } from '../layouts/application'

export function Login({ message, next, nonce }: { message?: string; next?: string; nonce?: string }) {
  return <Document title="Sign in to your account" nonce={nonce}>
    <div class="flex flex-col h-full"><div class="flex flex-col h-full px-6 py-12 bg-surface">
      <div class="grow flex flex-col justify-center">
        <div class="sm:mx-auto sm:w-full sm:max-w-md">
          <div class="flex justify-center mt-2 md:mb-6"><Brand classes="w-16 h-16 mb-6 text-3xl" /></div>
          <div class="space-y-2"><h2 class="text-3xl font-medium text-primary text-center">Sign in to your account</h2></div>
        </div>
        <div class="mt-0 md:mt-8 sm:mx-auto sm:w-full sm:max-w-lg">
          <Notice message={message} error />
          <form action="/sessions" method="post" class="space-y-4" data-turbo="false">
            {next && <input type="hidden" name="next" value={next} />}
            <div class="form-field">
              <label class="form-field__label" for="email">Email address</label>
              <input class="form-field__input" id="email" name="email" type="email" autocomplete="email" required placeholder="you@example.com" />
            </div>
            <div class="form-field">
              <label class="form-field__label" for="password">Password</label>
              <input class="form-field__input" id="password" name="password" type="password" autocomplete="current-password" required placeholder="Enter your password" />
            </div>
            <input type="submit" value="Log in" class="form-field__submit" />
          </form>
        </div>
      </div>
      <footer class="p-6"><div class="space-y-2 text-center text-xs text-secondary">
        <p>© {new Date().getFullYear()}, iFinance</p>
        <div class="flex justify-center items-center gap-2"><a href="/privacy" class="text-secondary" target="_blank">Privacy Policy</a><span>•</span>
          <a href="/terms" class="text-secondary" target="_blank">Terms of Service</a></div>
      </div></footer>
    </div></div>
  </Document>
}
