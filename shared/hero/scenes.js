// The pictures in the rotating hero, in order. Files live in public/hero/.
//
// To swap in a photo, replace a scene's layers: the whole photo as the "back"
// and the people cut out on a transparent ground as the "front", both the same
// size. "small" is the phone version. The ones here now are stand-in drawings.
//
// "caption" is the feeling of the scene. "notes" name the rented things in it:
// x and y are where the thing is, in percent of the picture, so set them again
// for a new photo and name only what can be seen. phone: false leaves a note
// out on phones.
const layers = (id, names = ['back', 'mid', 'front']) => names.map((name) => ({
  src: `/hero/${id}-${name}.webp`,
  small: `/hero/${id}-${name}-sm.webp`,
}))
const note = (name, x, y, more) => ({ name, x, y, ...more })

export const HERO_SCENES = [
  {
    id: 'keys', label: 'handing over car keys', layers: layers('keys'),
    caption: 'The road trip is on.',
    notes: [note('Car', 66, 62), note('Kayak', 75, 49)],
  },
  {
    id: 'guitar', label: 'handing over a guitar before a show', layers: layers('guitar'),
    caption: 'First night on stage.',
    notes: [note('Acoustic guitar', 74.5, 61), note('Drum set', 71.5, 50.5, { side: 'left' }), note('Stage lights', 77, 20)],
  },
  {
    id: 'party', label: 'a bounce house party', layers: layers('party'),
    caption: 'A birthday they’ll remember.',
    notes: [note('Bounce house', 62.5, 52), note('Popcorn machine', 68.5, 72, { phone: false })],
  },
  {
    id: 'camp', label: 'a weekend at the campsite', layers: layers('camp'),
    caption: 'Two nights under the stars.',
    notes: [note('Tent', 76, 60), note('Lantern', 72.7, 72, { phone: false })],
  },
  {
    id: 'build', label: 'building in the backyard', layers: layers('build'),
    caption: 'The backyard project, finally.',
    notes: [note('Mini excavator', 69, 57), note('Ladder', 82, 39, { side: 'left' }), note('Cordless drill', 69.5, 67.5, { phone: false })],
  },
  {
    id: 'snow', label: 'a day on the slopes', layers: layers('snow'),
    caption: 'First run of the season.',
    notes: [note('Snowboards', 65.5, 50), note('Goggles', 86, 32.5, { side: 'left' }), note('Helmet', 73, 63, { phone: false })],
  },
  {
    id: 'jetski', label: 'riding jet skis', layers: layers('jetski'),
    caption: 'One perfect day on the water.',
    notes: [note('Jet ski', 71.5, 48), note('Life jackets', 86, 60, { side: 'left' })],
  },
  {
    id: 'beach', label: 'a day at the beach', layers: layers('beach'),
    caption: 'The whole day at the beach.',
    notes: [note('Beach umbrella', 69, 34), note('Paddleboard', 82, 46, { side: 'left' }), note('Cooler', 77, 72, { phone: false })],
  },
  {
    id: 'shoot', label: 'a photo shoot', layers: layers('shoot'),
    caption: 'The shoot you’ve been planning.',
    notes: [note('Camera', 65, 46), note('Studio lights', 64, 24, { phone: false }), note('Backdrop', 82, 26, { side: 'left' }), note('Outfits', 75, 57)],
  },
]
