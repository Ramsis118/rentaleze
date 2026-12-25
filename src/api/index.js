const API_BASE = import.meta.env.VITE_API_URL || '/api'

class ApiClient {
    constructor() {
        this.accessToken = localStorage.getItem('accessToken')
        this.refreshing = null // shared promise so parallel requests refresh only once
    }

    setToken(token) {
        this.accessToken = token
        if (token) {
            localStorage.setItem('accessToken', token)
        } else {
            localStorage.removeItem('accessToken')
        }
    }

    setSession({ accessToken, refreshToken }) {
        this.setToken(accessToken)
        if (refreshToken) localStorage.setItem('refreshToken', refreshToken)
    }

    clearSession() {
        this.setToken(null)
        localStorage.removeItem('refreshToken')
    }

    // Swap the refresh token for a fresh pair. Returns true on success.
    async refreshSession() {
        const refreshToken = localStorage.getItem('refreshToken')
        if (!refreshToken) return false
        if (!this.refreshing) {
            this.refreshing = fetch(`${API_BASE}/auth/refresh`, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ refreshToken })
            })
                .then(async (r) => {
                    if (!r.ok) return false
                    this.setSession(await r.json())
                    return true
                })
                .catch(() => false)
                .finally(() => { this.refreshing = null })
        }
        return this.refreshing
    }

    async request(endpoint, options = {}, retried = false) {
        const headers = {
            ...options.headers
        }

        if (!(options.body instanceof FormData)) {
            headers['Content-Type'] = headers['Content-Type'] || 'application/json'
        }

        if (this.accessToken) {
            headers['Authorization'] = `Bearer ${this.accessToken}`
        }

        const response = await fetch(`${API_BASE}${endpoint}`, {
            ...options,
            headers
        })

        // Access tokens last 15 minutes: refresh quietly and try once more
        if (response.status === 401 && !retried && !endpoint.startsWith('/auth/') && localStorage.getItem('refreshToken')) {
            if (await this.refreshSession()) return this.request(endpoint, options, true)
            this.clearSession()
            window.dispatchEvent(new Event('auth:expired'))
        }

        let data
        try {
            data = await response.json()
        } catch {
            throw new Error(response.ok ? 'Unexpected server response' : `Request failed (${response.status})`)
        }

        if (!response.ok) {
            const err = new Error(data.error || 'Request failed')
            err.status = response.status
            err.data = data
            throw err
        }

        return data
    }

    // Auth
    async signup(userData) {
        const data = await this.request('/auth/signup', {
            method: 'POST',
            body: JSON.stringify(userData)
        })
        this.setSession(data)
        return data
    }

    async login(email, password) {
        const data = await this.request('/auth/login', {
            method: 'POST',
            body: JSON.stringify({ email, password })
        })
        this.setSession(data)
        return data
    }

    async logout() {
        const refreshToken = localStorage.getItem('refreshToken')
        try {
            await this.request('/auth/logout', {
                method: 'POST',
                body: JSON.stringify({ refreshToken })
            })
        } finally {
            this.clearSession()
        }
    }

    async getCurrentUser() {
        try {
            return await this.request('/auth/me')
        } catch (err) {
            // /auth/me is not auto-retried above (it's an /auth route), so refresh here
            if (await this.refreshSession()) return this.request('/auth/me')
            throw err
        }
    }

    // Listings
    async getListings(params = {}) {
        const query = new URLSearchParams(params).toString()
        return this.request(`/listings${query ? `?${query}` : ''}`)
    }

    async getListing(id) {
        return this.request(`/listings/${id}`)
    }

    async createListing(data) {
        return this.request('/listings', {
            method: 'POST',
            body: JSON.stringify(data)
        })
    }

    async getCategories() {
        return this.request('/listings/meta/categories')
    }

    async getMyListings() {
        return this.request('/listings/mine')
    }

    async updateListing(id, data) {
        return this.request(`/listings/${id}`, {
            method: 'PUT',
            body: JSON.stringify(data)
        })
    }

    async deleteListing(id) {
        return this.request(`/listings/${id}`, { method: 'DELETE' })
    }

    async uploadListingPhotos(files) {
        const form = new FormData()
        for (const f of files) form.append('photos', f)
        return this.request('/listings/photos', { method: 'POST', body: form })
    }

    // Bookings
    async createBooking(data) {
        return this.request('/bookings', {
            method: 'POST',
            body: JSON.stringify(data)
        })
    }

    async getMyBookings() {
        return this.request('/bookings/my')
    }

    async getOwnerBookings() {
        return this.request('/bookings/rentals')
    }

    // action: accept | decline | cancel | pickup | return
    async bookingAction(id, action, note) {
        return this.request(`/bookings/${id}/${action}`, {
            method: 'PUT',
            body: JSON.stringify(note ? { note } : {})
        })
    }

    async cancelBooking(id) {
        return this.bookingAction(id, 'cancel')
    }

    // ─── Payments (Stripe) ───
    async getPaymentsConfig() {
        return this.request('/payments/config')
    }

    // Returns { url } of a new Stripe Checkout page for an unpaid booking
    async payBooking(id) {
        return this.request(`/payments/bookings/${id}/checkout`, { method: 'POST' })
    }

    async syncBookingPayment(id) {
        return this.request(`/payments/bookings/${id}/sync`, { method: 'POST' })
    }

    async getPayoutStatus() {
        return this.request('/payments/connect/status')
    }

    async startPayoutSetup() {
        return this.request('/payments/connect/onboard', { method: 'POST' })
    }

    async openPayoutDashboard() {
        return this.request('/payments/connect/dashboard', { method: 'POST' })
    }
}

export const api = new ApiClient()
export default api
