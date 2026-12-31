import { mountHeroScenes } from '/hero/heroScenes.js'
import { HERO_SCENES } from '/hero/scenes.js'

mountHeroScenes(document.getElementById('scenes'), HERO_SCENES, {
  controls: document.getElementById('scene-controls'),
  notes: document.getElementById('scene-notes'),
})
