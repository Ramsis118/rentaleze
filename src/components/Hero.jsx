import React, { useRef, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import HeroScenes from './HeroScenes'

const LocationIcon = () => (
  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17.657 16.657L13.414 20.9a1.998 1.998 0 01-2.827 0l-4.244-4.243a8 8 0 1111.314 0z" />
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 11a3 3 0 11-6 0 3 3 0 016 0z" />
  </svg>
)

const CalendarIcon = () => (
  <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 7V3m8 4V3m-9 8h10M5 21h14a2 2 0 002-2V7a2 2 0 00-2-2H5a2 2 0 00-2 2v12a2 2 0 002 2z" />
  </svg>
)

const SearchIcon = () => (
  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M21 21l-6-6m2-5a7 7 0 11-14 0 7 7 0 0114 0z" />
  </svg>
)

const POPULAR_SEARCHES = [
  'Power washer', 'Camera kit', 'Camping tent', 'Kayak', 'Party tables', 'Drill set'
]

const TRUST_BADGES = [
  { icon: '🛡️', text: 'Two-way reviews' },
  { icon: '✅', text: 'Verified users' },
  { icon: '🇺🇸', text: 'Nationwide' },
]

export default function Hero() {
  const [query, setQuery] = useState('')
  const [location, setLocation] = useState('')
  const navigate = useNavigate()
  const sceneControls = useRef(null)
  const sceneNotes = useRef(null)

  const handleSearch = (e) => {
    e.preventDefault()
    const params = new URLSearchParams()
    if (query) params.set('q', query)
    if (location) params.set('loc', location)
    navigate(`/browse?${params.toString()}`)
  }

  return (
    <section className="relative overflow-hidden bg-rl-midnight pt-60 sm:pt-80 lg:pt-20 pb-20">
      {/* Decorative background: volt + electric glows over midnight */}
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        <div className="absolute -top-32 -right-24 w-[36rem] h-[28rem] bg-rl-blue rounded-full opacity-30 blur-3xl" />
        <div className="absolute -top-16 -left-24 w-96 h-72 bg-rl-electric rounded-full opacity-15 blur-3xl" />
        <div className="absolute bottom-0 right-1/3 w-80 h-48 bg-rl-blue-500 rounded-full opacity-20 blur-3xl" />
        {/* Subtle dot grid */}
        <div
          className="absolute inset-0 opacity-10"
          style={{
            backgroundImage: `radial-gradient(circle, #C7CCD6 1px, transparent 1px)`,
            backgroundSize: '40px 40px',
          }}
        />
        {/* Electric hairline at the top */}
        <div className="absolute top-0 inset-x-0 h-px bg-gradient-to-r from-transparent via-rl-electric/70 to-transparent" />
      </div>

      {/* Rotating pictures: a band on top on phones and tablets, beside the text from lg up.
          The shade keeps the headline readable over any picture. */}
      <div className="absolute isolate inset-x-0 top-0 h-80 sm:h-[26rem] lg:h-[700px]">
        <HeroScenes controlsRef={sceneControls} notesRef={sceneNotes} />
        <div className="hero-shade absolute inset-0 pointer-events-none" />
        <div ref={sceneNotes} className="hero-notes" />
      </div>

      <div className="relative max-w-7xl mx-auto px-4 sm:px-6"><div className="max-w-xl lg:max-w-md xl:max-w-xl">
        {/* Eyebrow badge */}
        <div className="inline-flex items-center gap-2 bg-rl-blue/15 border border-rl-electric/40 text-rl-blue-200 font-display text-xs font-bold uppercase tracking-[.14em] px-4 py-1.5 rounded-full mb-6">
          <span className="w-1.5 h-1.5 bg-rl-electric rounded-full animate-pulse" />
          The Amazon of Rentals — Now Live
        </div>

        {/* Main headline */}
        <h1 className="text-4xl sm:text-5xl xl:text-6xl font-black !text-white leading-[1.05] mb-5">
          <span className="text-chrome-gradient">Rent Anything.</span><br />
          <span className="text-volt-gradient">Earn From Everything.</span>
        </h1>

        <p className="text-lg text-[#D3D8E1] mb-8 leading-relaxed">
          The trusted marketplace where anyone can rent what they need or earn
          money from items sitting idle.
        </p>

        {/* Search card */}
        <form onSubmit={handleSearch} className="bg-white rounded-2xl p-2 flex flex-col sm:flex-row gap-2 mb-6 ring-1 ring-rl-electric/30 shadow-[0_24px_60px_-12px_rgba(31,91,255,.45)]">
          {/* Item search */}
          <div className="flex-1 flex items-center gap-3 px-4 py-2.5 rounded-xl bg-rl-gray-4 border border-rl-gray-3">
            <SearchIcon />
            <input
              type="text"
              placeholder="What do you need to rent?"
              value={query}
              onChange={e => setQuery(e.target.value)}
              className="flex-1 bg-transparent text-sm text-rl-dark placeholder-rl-gray-2 outline-none font-medium"
            />
          </div>

          {/* Divider */}
          <div className="hidden sm:block w-px bg-rl-gray-3" />

          {/* Location */}
          <div className="flex-1 flex items-center gap-3 px-4 py-2.5 rounded-xl bg-rl-gray-4 border border-rl-gray-3">
            <span className="text-rl-gray-2"><LocationIcon /></span>
            <input
              type="text"
              placeholder="City or ZIP code"
              value={location}
              onChange={e => setLocation(e.target.value)}
              className="flex-1 bg-transparent text-sm text-rl-dark placeholder-rl-gray-2 outline-none font-medium"
            />
          </div>

          <button
            type="submit"
            className="btn-volt px-7 py-3 shrink-0 text-sm"
          >
            <SearchIcon />
            Search
          </button>
        </form>

        {/* Popular searches */}
        <div className="flex flex-wrap items-center gap-2 mb-8">
          <span className="text-xs text-rl-chrome font-medium">Popular:</span>
          {POPULAR_SEARCHES.map(term => (
            <button
              key={term}
              onClick={() => navigate(`/browse?q=${encodeURIComponent(term)}`)}
              className="text-xs text-rl-blue-200 hover:text-white bg-rl-midnight/70 hover:bg-rl-blue/50 border border-rl-blue/40 px-3 py-1 rounded-full transition-colors"
            >
              {term}
            </button>
          ))}
        </div>

        {/* Trust badges */}
        <div className="flex items-center gap-x-6 gap-y-2 flex-wrap">
          {TRUST_BADGES.map(badge => (
            <div key={badge.text} className="flex items-center gap-2 text-rl-chrome text-sm">
              <span>{badge.icon}</span>
              <span>{badge.text}</span>
            </div>
          ))}
        </div>

        <div ref={sceneControls} className="mt-6 -ml-2" />
      </div></div>

      {/* Hero stats bar */}
      <div className="relative mt-8 border-t border-white/10">
        <div className="max-w-4xl mx-auto px-4 sm:px-6 pt-8 grid grid-cols-3 gap-4 text-center">
          {[
            { num: 'Any', label: 'Category' },
            { num: '$0', label: 'Listing Fee' },
            { num: '2-way', label: 'Reviews' },
          ].map(stat => (
            <div key={stat.label}>
              <div className="font-display text-2xl sm:text-3xl font-black text-white">{stat.num}</div>
              <div className="text-xs sm:text-sm text-rl-gray-2 mt-1">{stat.label}</div>
            </div>
          ))}
        </div>
      </div>
    </section>
  )
}
