import { useState, useEffect } from 'react'
import { useNavigate } from 'react-router-dom'
import BottomNav from '../components/BottomNav'

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api'

const FIELDS = [
  ['single_rate', 'Single Occupancy'],
  ['double_rate', 'Double Sharing'],
  ['triple_rate', 'Triple Sharing'],
  ['four_rate', 'Four Sharing'],
  ['child_with_bed_rate', 'Child 6-12 years, with bed'],
  ['child_without_bed_rate', 'Child 6-12 years, without bed']
]

function authHeaders(extra = {}) {
  const token = localStorage.getItem('authToken')
  return { ...extra, ...(token ? { Authorization: `Bearer ${token}` } : {}) }
}

function toForm(pricing) {
  return {
    single_rate: pricing?.sharingRates?.single ?? '',
    double_rate: pricing?.sharingRates?.double ?? '',
    triple_rate: pricing?.sharingRates?.triple ?? '',
    four_rate: pricing?.sharingRates?.four ?? '',
    child_with_bed_rate: pricing?.childWithBedRate ?? '',
    child_without_bed_rate: pricing?.childWithoutBedRate ?? ''
  }
}

export default function AdminTourPricing() {
  const navigate = useNavigate()
  const [memberForm, setMemberForm] = useState(null)
  const [guestForm, setGuestForm] = useState(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState({ member: false, guest: false })
  const [message, setMessage] = useState({ member: '', guest: '' })
  const [error, setError] = useState('')

  useEffect(() => { fetchPricing() }, [])

  async function fetchPricing() {
    try {
      setLoading(true)
      setError('')
      const res = await fetch(`${API_URL}/tour-pricing`)
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Unable to load pricing.')
      setMemberForm(toForm(data.member))
      setGuestForm(toForm(data.guest))
    } catch (err) {
      setError(err.message || 'Unable to load pricing.')
    } finally {
      setLoading(false)
    }
  }

  async function save(audience) {
    const form = audience === 'member' ? memberForm : guestForm
    setSaving(s => ({ ...s, [audience]: true }))
    setMessage(m => ({ ...m, [audience]: '' }))
    setError('')
    try {
      const res = await fetch(`${API_URL}/tour-pricing/${audience}`, {
        method: 'PUT',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify(form)
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Unable to save pricing.')
      setMessage(m => ({ ...m, [audience]: 'Saved.' }))
    } catch (err) {
      setError(err.message || 'Unable to save pricing.')
    } finally {
      setSaving(s => ({ ...s, [audience]: false }))
    }
  }

  function renderForm(audience, form, setForm) {
    if (!form) return null
    return (
      <div className="bg-white dark:bg-slate-900 p-5 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-4">
        <h3 className="text-base font-bold text-slate-900 dark:text-white capitalize">{audience} pricing</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          {FIELDS.map(([field, label]) => (
            <div key={field}>
              <label className="mb-1 block text-xs font-semibold text-slate-500">{label} (₹)</label>
              <input
                type="number" min="0" step="1"
                className="w-full rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm outline-none focus:border-emerald-600"
                value={form[field]}
                onChange={e => setForm(f => ({ ...f, [field]: e.target.value }))}
              />
            </div>
          ))}
        </div>
        <div className="flex items-center gap-3">
          <button
            type="button" disabled={saving[audience]}
            onClick={() => save(audience)}
            className="rounded-xl bg-emerald-700 px-5 py-2.5 text-sm font-bold text-white hover:bg-emerald-800 disabled:opacity-60"
          >
            {saving[audience] ? 'Saving…' : `Save ${audience} pricing`}
          </button>
          {message[audience] && <span className="text-sm font-semibold text-emerald-700">{message[audience]}</span>}
        </div>
      </div>
    )
  }

  return (
    <div className="min-h-screen w-full flex flex-col bg-slate-50 dark:bg-slate-900 pb-24">
      <header className="sticky top-0 z-20 bg-white/80 dark:bg-slate-900/80 backdrop-blur-md px-4 sm:px-6 py-4 border-b border-slate-200 dark:border-slate-800">
        <div className="flex items-center gap-3 max-w-3xl mx-auto">
          <button onClick={() => navigate(-1)} className="flex items-center justify-center size-10 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 transition-colors">
            <span className="material-symbols-outlined">arrow_back</span>
          </button>
          <div>
            <h2 className="text-lg sm:text-xl font-bold text-slate-900 dark:text-white">Tour Pricing</h2>
            <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">Elixir Woods Tour</p>
          </div>
        </div>
      </header>

      <div className="max-w-3xl mx-auto w-full px-4 sm:px-6 py-6 space-y-5">
        {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}
        {loading ? (
          <div className="text-center py-8 text-sm text-slate-500">Loading pricing…</div>
        ) : (
          <>
            {renderForm('member', memberForm, setMemberForm)}
            {renderForm('guest', guestForm, setGuestForm)}
          </>
        )}
      </div>

      <BottomNav />
    </div>
  )
}
