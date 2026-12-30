const $ = (q, from = document) => from.querySelector(q)
const $$ = (q, from = document) => [...from.querySelectorAll(q)]
const calm = matchMedia('(prefers-reduced-motion: reduce)').matches
const wait = ms => new Promise(r => setTimeout(r, ms))

/* El botón nombra el sistema de quien mira */
const system = /Windows/.test(navigator.userAgent) ? 'Windows' : /Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints < 2 ? 'Mac' : ''
if (system) for (const a of $$('[data-get]')) a.textContent = `Descargar para ${system}`

/* La portada: cada vez que se pasa el link se asoma alguien */
const crowd = $$('.one')
const pass = $('[data-pass]')
const inside = () => crowd.filter(o => o.classList.contains('up')).length
function tell() {
  $('[data-count]').textContent = inside()
  pass.textContent = inside() === 4 ? 'Volver a empezar' : 'Pasar el link'
}
const enter = () => (crowd.find(o => !o.classList.contains('up'))?.classList.add('up'), tell())
let touched = false
pass.addEventListener('click', () => {
  touched = true
  if (inside() < 4) return enter()
  for (const o of crowd.slice(1)) o.classList.remove('up')
  tell()
})
// Al tocar a alguien, se esconde un momento.
for (const o of crowd)
  o.addEventListener('click', async () => {
    o.classList.add('down')
    await wait(650)
    o.classList.remove('down')
  })
void (async () => {
  for (const ms of [1100, 700, 900]) {
    await wait(calm ? 0 : ms)
    if (touched) return
    enter()
  }
})()

/* Los ojos siguen al ratón y parpadean */
const faces = () => $$('.eyes')
const set = (eyes, x, y, tall = 1) => (eyes.style.transform = `translate(${x}px, ${y}px) scaleY(${tall})`)
if (!calm) {
  let [mx, my, asked] = [innerWidth * 0.3, innerHeight * 0.3, false]
  const look = () => {
    asked = false
    for (const eyes of faces()) {
      const box = eyes.ownerSVGElement.getBoundingClientRect()
      if (box.bottom < -50 || box.top > innerHeight + 50 || !box.width) continue
      const [dx, dy] = [mx - box.left - box.width / 2, my - box.top - box.height / 2]
      const far = Math.hypot(dx, dy) || 1
      const pull = Math.min(1, far / 260)
      set(eyes, (dx / far) * 22 * pull, (dy / far) * 15 * pull)
    }
  }
  const ask = () => asked || ((asked = true), requestAnimationFrame(look))
  addEventListener('pointermove', e => (([mx, my] = [e.clientX, e.clientY]), ask()), { passive: true })
  addEventListener('scroll', ask, { passive: true })
  ask()
  const blink = async () => {
    const all = faces()
    const eyes = all[Math.floor(Math.random() * all.length)]
    const was = eyes.style.transform
    eyes.style.transform = `${was.replace(/scaleY.*/, '')} scaleY(0.1)`
    await wait(110)
    eyes.style.transform = was
    setTimeout(blink, 500 + Math.random() * 1200)
  }
  setTimeout(blink, 2000)
}

/* Las burbujas: se sueltan y van al lado más cercano, con rebote, como en la app */
const desk = $('[data-desk]')
if (desk) {
  const tip = $('.tip', desk)
  const size = 84
  const edge = 18
  const bubs = $$('.bub', desk).map((el, i) => ({ el, x: 0, y: 0, vx: 0, vy: 0, row: i, side: 1, held: false, lift: null }))
  const goal = b => [b.side > 0 ? desk.clientWidth - size - edge : edge, b.lift ?? desk.clientHeight / 2 + (b.row - 1) * (size + 22) - size / 2]
  const put = b => (b.el.style.transform = `translate(${b.x}px, ${b.y}px)`)
  const hint = b => {
    tip.hidden = !b
    if (!b) return
    tip.textContent = b.el.dataset.say
    const x = b.x > desk.clientWidth / 2 ? b.x - tip.offsetWidth - 14 : b.x + size + 14
    tip.style.transform = `translate(${x}px, ${b.y + (size - tip.offsetHeight) / 2}px)`
  }
  let running = false
  const step = () => {
    let moving = false
    for (const b of bubs) {
      if (b.held) continue
      const [gx, gy] = goal(b)
      b.vx = (b.vx + (gx - b.x) * 0.07) * 0.78
      b.vy = (b.vy + (gy - b.y) * 0.07) * 0.78
      b.x += b.vx
      b.y += b.vy
      if (Math.abs(b.vx) + Math.abs(b.vy) + Math.abs(gx - b.x) + Math.abs(gy - b.y) > 0.3) moving = true
      else [b.x, b.y] = [gx, gy]
      put(b)
    }
    if (moving) requestAnimationFrame(step)
    else running = false
  }
  const run = () => {
    if (calm) return bubs.forEach(b => (([b.x, b.y] = goal(b)), put(b)))
    if (!running) (running = true), requestAnimationFrame(step)
  }
  const home = () => bubs.forEach(b => (([b.x, b.y] = goal(b)), put(b)))
  /** Que no caiga encima de otra del mismo lado. */
  const settle = b => {
    const max = desk.clientHeight - size - edge
    b.lift = Math.min(max, Math.max(edge, b.y))
    const others = bubs.filter(o => o !== b && o.side === b.side).map(o => goal(o)[1])
    const free = y => y >= edge && y <= max && others.every(o => Math.abs(o - y) >= size + 12)
    for (let d = 0; d < max; d += 4) {
      const y = [b.lift - d, b.lift + d].find(free)
      if (y !== undefined) return (b.lift = y)
    }
  }
  for (const b of bubs) {
    let from = null
    b.el.addEventListener('pointerdown', e => {
      for (const o of bubs) o.lift = goal(o)[1]
      from = [e.clientX - b.x, e.clientY - b.y]
      b.held = true
      b.el.setPointerCapture(e.pointerId)
      hint(null)
    })
    b.el.addEventListener('pointermove', e => {
      if (!from) return
      const [x, y] = [e.clientX - from[0], e.clientY - from[1]]
      ;[b.vx, b.vy, b.x, b.y] = [x - b.x, y - b.y, x, y]
      put(b)
    })
    const drop = () => {
      if (!from) return
      from = null
      b.held = false
      b.side = b.x + size / 2 + b.vx * 6 > desk.clientWidth / 2 ? 1 : -1
      settle(b)
      run()
    }
    b.el.addEventListener('pointerup', drop)
    b.el.addEventListener('pointercancel', drop)
    b.el.addEventListener('pointerenter', () => b.held || hint(b))
    b.el.addEventListener('pointerleave', () => hint(null))
    b.el.addEventListener('focus', () => b.el.matches(':focus-visible') && hint(b))
    b.el.addEventListener('blur', () => hint(null))
    b.el.addEventListener('keydown', e => {
      if (!/^Arrow(Left|Right)$/.test(e.key)) return
      e.preventDefault()
      hint(null)
      b.side = e.key === 'ArrowLeft' ? -1 : 1
      settle(b)
      run()
    })
  }
  new ResizeObserver(() => (bubs.forEach(b => (b.lift = null)), home())).observe(desk)
}

/* Quién habla con quién */
const mesh = $('.mesh')
const people = [
  ['Tú', '#fff'],
  ['Ana', '#8d8d97'],
  ['Eva', '#3fe08a'],
  ['Sam', '#fff'],
]
function draw(n) {
  const spots = { 2: [[110, 250], [450, 250]], 3: [[280, 90], [100, 390], [460, 390]], 4: [[110, 100], [450, 100], [110, 400], [450, 400]] }[n]
  let lines = ''
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const at = `x1="${spots[i][0]}" y1="${spots[i][1]}" x2="${spots[j][0]}" y2="${spots[j][1]}"`
      lines += `<line ${at} /><line class="run" ${at} />`
    }
  const heads = spots.map(([x, y], i) => `<g transform="translate(${x - 60} ${y - 60})"><circle cx="60" cy="60" r="60" fill="#212125" /><clipPath id="c${i}"><circle cx="60" cy="60" r="60" /></clipPath><g clip-path="url(#c${i})"><path d="M26 120V68a34 34 0 0 1 68 0v52Z" fill="${people[i][1]}" /><rect x="42" y="58" width="10" height="19" rx="5" fill="#0b0b0c" /><rect x="68" y="58" width="10" height="19" rx="5" fill="#0b0b0c" /></g><text x="60" y="${y < 260 && n > 2 ? -18 : 148}">${people[i][0]}</text></g>`)
  mesh.innerHTML = lines + heads.join('')
  $('[data-up]').textContent = `${(n - 1) * 6} Mb/s`
  for (const b of $$('[data-n]')) b.setAttribute('aria-pressed', b.dataset.n == n)
}
for (const b of $$('[data-n]')) b.addEventListener('click', () => draw(+b.dataset.n))
draw(4)

$('[data-copy]').addEventListener('click', async e => {
  const b = e.currentTarget
  const done = await navigator.clipboard.writeText($('.term code').textContent).then(() => true, () => false)
  b.textContent = done ? 'Copiado' : 'Selecciónalo a mano'
  await wait(1600)
  b.textContent = 'Copiar'
})

/* Al final, vuelve a asomarse */
new IntersectionObserver(([e]) => $('.peek').classList.toggle('up', e.isIntersecting), { threshold: 0.35 }).observe($('.word'))
