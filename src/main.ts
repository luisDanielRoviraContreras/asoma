import '@fontsource-variable/geist'
import { createApp } from 'vue'
import './style.css'

// La misma página hace también de burbujas, en su propia ventana. Cada una carga solo lo suyo.
const bubbles = location.hash === '#burbujas'
document.documentElement.classList.toggle('clear', bubbles)
void (bubbles ? import('./components/Bubbles.vue') : import('./App.vue')).then(it => createApp(it.default).mount('#app'))
