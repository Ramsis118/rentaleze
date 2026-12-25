// Two-month calendar. Shows unavailable days (booked / blocked) and, optionally, lets the
// person pick a range by clicking a first and last day. Ranges are [start, end): end = free again.
import React, { useMemo, useState } from 'react'

const pad = (n) => String(n).padStart(2, '0')
const ymd = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const addDays = (s, n) => { const d = new Date(`${s}T12:00:00`); d.setDate(d.getDate() + n); return ymd(d) }
const WEEK = ['S', 'M', 'T', 'W', 'T', 'F', 'S']

export default function AvailabilityCalendar({ ranges = [], selected, onSelect, months = 2, legend = true }) {
    const today = ymd(new Date())
    const [offset, setOffset] = useState(0)
    const [anchor, setAnchor] = useState(null)   // first click of a range
    const takenDay = useMemo(() => {
        const map = {}
        for (const r of ranges) for (let d = r.start; d < r.end; d = addDays(d, 1)) map[d] = r.kind
        return map
    }, [ranges])

    const click = (day) => {
        if (!onSelect || day < today || takenDay[day]) return
        if (!anchor || day <= anchor) { setAnchor(day); onSelect({ start: day, end: addDays(day, 1) }); return }
        // Don't let a range run across unavailable days
        for (let d = anchor; d <= day; d = addDays(d, 1)) if (takenDay[d]) { setAnchor(day); onSelect({ start: day, end: addDays(day, 1) }); return }
        onSelect({ start: anchor, end: addDays(day, 1) })
        setAnchor(null)
    }

    const base = new Date()
    base.setDate(1)
    base.setMonth(base.getMonth() + offset)
    const monthList = Array.from({ length: months }, (_, i) => new Date(base.getFullYear(), base.getMonth() + i, 1))

    return (
        <div>
            <div className="flex items-center justify-between mb-2">
                <button type="button" onClick={() => setOffset(o => Math.max(0, o - 1))} disabled={offset === 0}
                    className="text-sm px-2 py-1 rounded-lg hover:bg-rl-gray-4 disabled:opacity-30" aria-label="Previous month">‹</button>
                <button type="button" onClick={() => setOffset(o => Math.min(11, o + 1))}
                    className="text-sm px-2 py-1 rounded-lg hover:bg-rl-gray-4" aria-label="Next month">›</button>
            </div>
            <div className={`grid gap-4 ${months > 1 ? 'sm:grid-cols-2' : ''}`}>
                {monthList.map(m => {
                    const first = m.getDay()
                    const days = new Date(m.getFullYear(), m.getMonth() + 1, 0).getDate()
                    return (
                        <div key={ymd(m)}>
                            <p className="text-sm font-bold text-rl-dark text-center mb-1">{m.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })}</p>
                            <div className="grid grid-cols-7 text-[10px] text-rl-gray text-center mb-1">{WEEK.map((w, i) => <span key={i}>{w}</span>)}</div>
                            <div className="grid grid-cols-7 gap-0.5">
                                {Array.from({ length: first }, (_, i) => <span key={`b${i}`} />)}
                                {Array.from({ length: days }, (_, i) => {
                                    const day = ymd(new Date(m.getFullYear(), m.getMonth(), i + 1))
                                    const kind = takenDay[day]
                                    const past = day < today
                                    const inSel = selected && day >= selected.start && day < selected.end
                                    const cls = past ? 'text-rl-gray-3'
                                        : kind === 'booked' ? 'bg-red-50 text-red-300 line-through'
                                        : kind === 'blocked' ? 'bg-rl-gray-4 text-rl-gray-2 line-through'
                                        : inSel ? 'bg-rl-blue text-white font-bold'
                                        : anchor === day ? 'ring-2 ring-rl-blue text-rl-dark'
                                        : 'text-rl-dark hover:bg-rl-blue-50'
                                    return (
                                        <button type="button" key={day} onClick={() => click(day)} disabled={past || !!kind || !onSelect}
                                            title={kind === 'booked' ? 'Booked' : kind === 'blocked' ? 'Not available' : ''}
                                            className={`text-xs h-7 rounded-md ${cls} ${onSelect && !past && !kind ? 'cursor-pointer' : 'cursor-default'}`}>
                                            {i + 1}
                                        </button>
                                    )
                                })}
                            </div>
                        </div>
                    )
                })}
            </div>
            {legend && (
                <div className="flex flex-wrap gap-3 text-[11px] text-rl-gray mt-2">
                    <span className="flex items-center gap-1"><span className="w-3 h-3 rounded bg-red-50 border border-red-200" />Booked</span>
                    <span className="flex items-center gap-1"><span className="w-3 h-3 rounded bg-rl-gray-4 border border-rl-gray-3" />Not available</span>
                    {onSelect && <span className="flex items-center gap-1"><span className="w-3 h-3 rounded bg-rl-blue" />Your dates</span>}
                </div>
            )}
        </div>
    )
}

export const rangesOverlap = (ranges, start, end) => ranges.some(r => r.start < end && r.end > start)
