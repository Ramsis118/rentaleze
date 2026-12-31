// Rotating layered pictures behind a hero section.
//
// Each scene is a stack of same-size pictures: the background first, the people
// last. The background drifts slowly while the front barely moves, then the
// scene fades into the next one. All movement is CSS transforms and opacity
// (see heroScenes.css), so it stays off the main thread.
//
// A scene can also carry a caption and small notes that fade in one by one and
// name the rented things in it. They go in their own element so that the shade
// over the pictures doesn't dim them.
//
// Used by the React hero (src/components/HeroScenes.jsx) and by the plain
// coming-soon page (server/waitlist/hero-init.js). No dependencies.

const EXIT_MS = 1600 // matches the fade in heroScenes.css

const mq = (q) => (window.matchMedia ? window.matchMedia(q) : { matches: false })
const listen = (list, fn) => {
  if (list.addEventListener) { list.addEventListener('change', fn); return () => list.removeEventListener('change', fn) }
  return () => {}
}

/**
 * @param {HTMLElement} root      empty, positioned element that fills the hero
 * @param {Array<{id:string,label:string,layers:Array<{src:string,small?:string,drift?:number}>}>} scenes
 *        each may add caption:string and notes:Array<{name:string,x:number,y:number,side?:'left',phone?:false}>,
 *        with x and y as percent of the picture
 * @param {{interval?:number, controls?:HTMLElement, notes?:HTMLElement}} [options]
 * @returns {() => void} removes everything again
 */
export function mountHeroScenes(root, scenes, { interval = 8000, controls, notes } = {}) {
  const reduced = mq('(prefers-reduced-motion: reduce)')
  const phone = mq('(max-width: 767px)').matches
  const saveData = Boolean(navigator.connection && navigator.connection.saveData)
  const off = []
  let current = -1
  let timer = 0
  let visible = true
  let stopped = reduced.matches || saveData
  let gone = false

  root.classList.add('hs')
  root.setAttribute('aria-hidden', 'true')
  root.style.setProperty('--hs-time', `${interval + EXIT_MS}ms`)

  // Pictures are only created when their scene is about to be shown
  const slides = scenes.map((scene) => {
    const el = document.createElement('div')
    el.className = 'hs-scene'
    el.dataset.scene = scene.id
    root.append(el)
    return { el, scene, ready: null }
  })

  function load(i) {
    const slide = slides[i]
    if (slide.ready) return slide.ready
    const imgs = slide.scene.layers.map((layer, n) => {
      const img = new Image()
      img.className = 'hs-layer'
      img.alt = ''
      img.decoding = 'async'
      if (i > 0) img.fetchPriority = 'low'
      const steps = [1.6, 0.8, 0.25] // percent of the picture's width, back to front
      const drift = layer.drift ?? steps[Math.min(steps.length - 1, slide.scene.layers.length - 1 === n ? 2 : n)]
      img.style.setProperty('--hs-drift', `${drift * (i % 2 ? -1 : 1)}%`)
      // Chosen by screen size and not by srcset: sharp phone screens would pull the large files
      img.src = phone && layer.small ? layer.small : layer.src
      slide.el.append(img)
      return img
    })
    slide.ready = Promise.all(imgs.map((img) => new Promise((resolve, reject) => {
      if (img.complete && img.naturalWidth) return resolve()
      img.onload = resolve
      img.onerror = () => reject(new Error(`Hero picture did not load: ${img.src}`))
    })))
    slide.ready.catch(() => {})
    return slide.ready
  }

  // The names of the rented things, each starting at a dot on the thing itself
  const groups = notes ? scenes.map((scene) => {
    const el = document.createElement('div')
    el.className = 'hs-notes-scene'
    const list = (scene.notes || []).filter((note) => !phone || note.phone !== false)
    const pins = list.map((note, n) => {
      const pin = document.createElement('span')
      pin.className = 'hs-note'
      pin.textContent = note.name
      pin.style.setProperty('--hs-at', `${1100 + n * 800}ms`)
      el.append(pin)
      return { pin, note }
    })
    if (scene.caption) {
      const line = document.createElement('p')
      line.className = 'hs-caption'
      const words = document.createElement('span')
      words.textContent = scene.caption
      const offer = document.createElement('span')
      offer.className = 'hs-offer'
      offer.textContent = 'Rent the rest.'
      offer.style.setProperty('--hs-at', `${1100 + list.length * 800}ms`)
      line.append(words, ' ', offer)
      el.append(line)
    }
    notes.append(el)
    return { el, pins }
  }) : []
  if (notes) {
    notes.classList.add('hs-notes')
    notes.setAttribute('aria-hidden', 'true') // the dots' labels say the same
  }

  // Follows the crop: the pictures are cut to fit, so a thing's place on screen depends on the screen
  function place(i) {
    if (!groups[i]) return
    const img = slides[i].el.querySelector('.hs-layer')
    const area = root.getBoundingClientRect()
    const box = notes.getBoundingClientRect()
    if (!img || !area.width) return
    const { naturalWidth: w = 1, naturalHeight: h = 1 } = img
    const [px, py] = (getComputedStyle(img).objectPosition || '').split(' ').map((v) => (parseFloat(v) || 0) / 100)
    const fit = Math.max(area.width / w, area.height / h)
    const zoom = 1.06 // the middle of the drift in heroScenes.css
    const at = (size, picture, pos, percent) => {
      const spot = (size - picture * fit) * (pos ?? 0.5) + (percent / 100) * picture * fit
      return (spot - size / 2) * zoom + size / 2
    }
    const caption = groups[i].el.querySelector('.hs-caption')
    const lowest = caption && phone ? caption.offsetTop - 18 : box.height - 18
    groups[i].pins.forEach(({ pin, note }) => {
      const x = Math.min(Math.max(at(area.width, w, px, note.x) + area.left - box.left, 16), box.width - 16)
      const y = Math.min(Math.max(at(area.height, h, py, note.y), 18), lowest)
      const flip = note.side === 'left' ? x - pin.offsetWidth > 0 : x + pin.offsetWidth > box.width
      pin.classList.toggle('is-flipped', flip)
      pin.style.left = `${Math.round(x)}px`
      pin.style.top = `${Math.round(y)}px`
    })
  }

  // Dots and a pause button. Anything that moves by itself needs a way to stop it.
  const dots = []
  let pauseBtn
  if (controls && scenes.length > 1) {
    controls.classList.add('hs-controls')
    controls.setAttribute('role', 'group')
    controls.setAttribute('aria-label', 'Pictures')
    pauseBtn = document.createElement('button')
    pauseBtn.type = 'button'
    pauseBtn.className = 'hs-pause'
    pauseBtn.addEventListener('click', () => { stopped = !stopped; sync() })
    controls.append(pauseBtn)
    scenes.forEach((scene, i) => {
      const dot = document.createElement('button')
      dot.type = 'button'
      dot.className = 'hs-dot'
      const rented = (scene.notes || []).map((note) => note.name.toLowerCase()).join(', ')
      dot.setAttribute('aria-label', `Show picture ${i + 1} of ${scenes.length}: ${scene.label}${rented ? `. To rent: ${rented}` : ''}`)
      dot.addEventListener('click', () => show(i))
      controls.append(dot)
      dots.push(dot)
    })
  }

  function sync() {
    const running = !stopped && visible && !document.hidden
    root.classList.toggle('hs-still', !running)
    if (notes) {
      notes.classList.toggle('hs-still', !running)
      notes.classList.toggle('hs-all', stopped) // paused: every note stays up
    }
    if (pauseBtn) {
      pauseBtn.setAttribute('aria-label', stopped ? 'Play the pictures' : 'Pause the pictures')
      pauseBtn.classList.toggle('is-paused', stopped)
    }
    clearTimeout(timer)
    if (running && scenes.length > 1 && current >= 0) timer = setTimeout(() => show((current + 1) % scenes.length), interval)
  }

  let request = 0
  async function show(i) {
    const mine = ++request
    clearTimeout(timer)
    try { await load(i) } catch {
      // A missing picture never blanks the hero: keep the scene that is up and try the one after
      slides[i].failed = true
      if (gone || mine !== request) return
      const next = scenes.map((_, n) => (i + 1 + n) % scenes.length).find((n) => !slides[n].failed)
      if (next === undefined || next === current) return
      show(next)
      return
    }
    if (gone || mine !== request || i === current) { if (!gone && mine === request) sync(); return }
    const old = slides[current]
    const both = (n) => [slides[n].el, groups[n] && groups[n].el].filter(Boolean)
    scenes.forEach((_, n) => both(n).forEach((el) => el.classList.remove('is-leaving')))
    if (old) {
      const leaving = both(current)
      leaving.forEach((el) => { el.classList.remove('is-on'); el.classList.add('is-leaving') })
      setTimeout(() => leaving.forEach((el) => el.classList.remove('is-leaving')), EXIT_MS)
    }
    place(i)
    both(i).forEach((el) => el.classList.add('is-on'))
    current = i
    dots.forEach((dot, n) => dot.setAttribute('aria-current', n === i ? 'true' : 'false'))
    sync()
    // Have the next one ready before its turn, but never ahead of the page itself
    if (!stopped) setTimeout(() => { if (!gone) load((i + 1) % scenes.length) }, 1500)
  }

  if ('IntersectionObserver' in window) {
    const io = new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; sync() })
    io.observe(root)
    off.push(() => io.disconnect())
  }
  if (notes && 'ResizeObserver' in window) {
    const ro = new ResizeObserver(() => { if (current >= 0) place(current) })
    ro.observe(root)
    off.push(() => ro.disconnect())
  }
  document.addEventListener('visibilitychange', sync)
  off.push(() => document.removeEventListener('visibilitychange', sync))
  off.push(listen(reduced, () => { stopped = reduced.matches; sync() }))

  sync()
  show(0)

  return () => {
    gone = true
    clearTimeout(timer)
    off.forEach((fn) => fn())
    root.replaceChildren()
    root.classList.remove('hs', 'hs-still')
    if (notes) { notes.replaceChildren(); notes.classList.remove('hs-notes', 'hs-still', 'hs-all') }
    if (controls) { controls.replaceChildren(); controls.classList.remove('hs-controls') }
  }
}
