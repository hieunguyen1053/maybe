export function Footer() {
  return <footer class="p-6"><div class="space-y-2 text-center text-xs text-secondary">
    <p>© {new Date().getFullYear()}, iFinance</p>
    <div class="flex justify-center items-center gap-2">
      <a href="/privacy" class="text-secondary" target="_blank" rel="noopener">Privacy Policy</a><span>•</span>
      <a href="/terms" class="text-secondary" target="_blank" rel="noopener">Terms of Service</a>
    </div>
  </div></footer>
}
