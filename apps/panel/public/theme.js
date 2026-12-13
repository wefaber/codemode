// Tema antes del primer pintado (sin script inline: la CSP sólo deja 'self'). Oscuro por defecto, como forest.
try {
  if (localStorage.getItem('codemode-panel-theme') === 'light')
    document.documentElement.dataset.theme = 'light'
} catch {}
