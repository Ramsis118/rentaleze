import React, { useEffect, useRef } from 'react'
import { mountHeroScenes } from '../../shared/hero/heroScenes.js'
import { HERO_SCENES } from '../../shared/hero/scenes.js'
import '../../shared/hero/heroScenes.css'

// The rotating pictures behind the home page hero.
// controlsRef: where the dots and the pause button go, so they can sit above the pictures.
// notesRef: where the names of the rented things go, on top of the shade.
export default function HeroScenes({ controlsRef, notesRef }) {
  const root = useRef(null)
  useEffect(() => mountHeroScenes(root.current, HERO_SCENES, {
    controls: controlsRef?.current,
    notes: notesRef?.current,
  }), [controlsRef, notesRef])
  return <div ref={root} />
}
