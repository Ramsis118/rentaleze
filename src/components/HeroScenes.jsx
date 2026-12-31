import React, { useEffect, useRef } from 'react'
import { mountHeroScenes } from '../../shared/hero/heroScenes.js'
import { HERO_SCENES } from '../../shared/hero/scenes.js'
import '../../shared/hero/heroScenes.css'

// The rotating pictures behind the home page hero.
// controlsRef: where the dots and the pause button go, so they can sit above the pictures.
export default function HeroScenes({ controlsRef }) {
  const root = useRef(null)
  useEffect(() => mountHeroScenes(root.current, HERO_SCENES, { controls: controlsRef?.current }), [controlsRef])
  return <div ref={root} />
}
