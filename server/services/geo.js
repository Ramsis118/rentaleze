// US ZIP code → coordinates (offline, from the `zipcodes` package) and distances in miles.
import zipcodes from 'zipcodes'

export function lookupZip(zip) {
    const z = String(zip || '').trim().slice(0, 5)
    if (!/^\d{5}$/.test(z)) return null
    const hit = zipcodes.lookup(z)
    if (!hit || typeof hit.latitude !== 'number') return null
    return { zip: z, lat: hit.latitude, lng: hit.longitude, city: hit.city, state: hit.state }
}

export function milesBetween(lat1, lng1, lat2, lng2) {
    const R = 3958.8
    const rad = (d) => (d * Math.PI) / 180
    const dLat = rad(lat2 - lat1)
    const dLng = rad(lng2 - lng1)
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dLng / 2) ** 2
    return 2 * R * Math.asin(Math.sqrt(a))
}

// A rough box around a point, for a fast SQL pre-filter before the exact distance check
export function boundingBox(lat, lng, miles) {
    const dLat = miles / 69
    const dLng = miles / (69 * Math.max(Math.cos((lat * Math.PI) / 180), 0.01))
    return { minLat: lat - dLat, maxLat: lat + dLat, minLng: lng - dLng, maxLng: lng + dLng }
}
