// The pictures in the rotating hero, in order. Files live in public/hero/.
//
// To swap in a photo, replace a scene's layers: the whole photo as the "back"
// and the people cut out on a transparent ground as the "front", both the same
// size. "small" is the phone version. The ones here now are stand-in drawings.
const layers = (id, names) => names.map((name) => ({
  src: `/hero/${id}-${name}.webp`,
  small: `/hero/${id}-${name}-sm.webp`,
}))

export const HERO_SCENES = [
  { id: 'keys', label: 'handing over car keys', layers: layers('keys', ['back', 'mid', 'front']) },
  { id: 'guitar', label: 'handing over a guitar before a show', layers: layers('guitar', ['back', 'mid', 'front']) },
  { id: 'party', label: 'a bounce house party', layers: layers('party', ['back', 'mid', 'front']) },
]
