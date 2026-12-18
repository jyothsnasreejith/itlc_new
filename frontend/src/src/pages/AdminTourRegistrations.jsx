import { useState, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { supabase } from '../lib/supabase'
import BottomNav from '../components/BottomNav'

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api'

function authHeaders(extra = {}) {
  const token = localStorage.getItem('authToken')
  return { ...extra, ...(token ? { Authorization: `Bearer ${token}` } : {}) }
}

const OCCUPANT_TYPE_LABELS = {
  adult: 'Adult',
  child_with_bed: 'Child (6-12y, with bed)',
  child_without_bed: 'Child (6-12y, without bed)',
  child_below6: 'Child (<6y)'
}

function safeParseRooms(raw) {
  if (Array.isArray(raw)) return raw
  if (typeof raw === 'string') { try { return JSON.parse(raw) } catch { return [] } }
  return []
}

function roomSummary(room) {
  const occupants = room.occupants || []
  if (occupants.length) return occupants.map(o => `${o.name}${o.type && o.type !== 'adult' ? ` (${OCCUPANT_TYPE_LABELS[o.type] || o.type})` : ''}${o.mobileNumber ? ` – ${o.mobileNumber}` : ''}`).join(', ')
  const parts = []
  if (room.adultCount) parts.push(`${room.adultCount} adult(s)`)
  if (room.childrenWithBed) parts.push(`${room.childrenWithBed} child(6-12)`)
  if (room.childrenWithoutBed) parts.push(`${room.childrenWithoutBed} child(12+)`)
  if (room.childrenBelowFive) parts.push(`${room.childrenBelowFive} child(<6)`)
  return parts.join(', ')
}

function roomCounts(room) {
  const occupants = room.occupants || []
  if (occupants.length) {
    return occupants.reduce((c, o) => {
      if (o.type === 'adult') c.adult += 1
      else if (o.type === 'child_with_bed') c.child_with_bed += 1
      else if (o.type === 'child_without_bed') c.child_without_bed += 1
      else if (o.type === 'child_below6') c.child_below6 += 1
      return c
    }, { adult: 0, child_with_bed: 0, child_without_bed: 0, child_below6: 0 })
  }
  return {
    adult: room.adultCount || 0,
    child_with_bed: room.childrenWithBed || 0,
    child_without_bed: room.childrenWithoutBed || 0,
    child_below6: room.childrenBelowFive || 0
  }
}

function registrationCounts(rooms) {
  return (rooms || []).reduce((c, room) => {
    const rc = roomCounts(room)
    c.adult += rc.adult
    c.child_with_bed += rc.child_with_bed
    c.child_without_bed += rc.child_without_bed
    c.child_below6 += rc.child_below6
    return c
  }, { adult: 0, child_with_bed: 0, child_without_bed: 0, child_below6: 0 })
}

export default function AdminTourRegistrations() {
  const navigate = useNavigate()
  const [allRegistrations, setAllRegistrations] = useState([])
  const [registrations, setRegistrations] = useState([])
  const [responseFilter, setResponseFilter] = useState('all')
  const [typeFilter, setTypeFilter] = useState('all')
  const [sortOrder, setSortOrder] = useState('newest')
  const [searchQuery, setSearchQuery] = useState('')
  const [loading, setLoading] = useState(true)
  const [exportOpen, setExportOpen] = useState(false)
  const exportRef = useRef(null)

  useEffect(() => { fetchRegistrations() }, [])

  useEffect(() => {
    function handleClickOutside(e) {
      if (exportRef.current && !exportRef.current.contains(e.target)) setExportOpen(false)
    }
    document.addEventListener('mousedown', handleClickOutside)
    return () => document.removeEventListener('mousedown', handleClickOutside)
  }, [])

  useEffect(() => {
    let filtered = allRegistrations
    if (responseFilter !== 'all') filtered = filtered.filter(r => r.response === responseFilter)
    if (typeFilter === 'member') filtered = filtered.filter(r => !r.is_guest)
    else if (typeFilter === 'guest') filtered = filtered.filter(r => r.is_guest)
    if (searchQuery) {
      const q = searchQuery.toLowerCase()
      filtered = filtered.filter(r =>
        r.participant_name?.toLowerCase().includes(q) ||
        r.participant_phone?.toLowerCase().includes(q) ||
        r.member?.full_name?.toLowerCase().includes(q)
      )
    }
    filtered = [...filtered].sort((a, b) => {
      const ta = new Date(a.created_at || 0).getTime()
      const tb = new Date(b.created_at || 0).getTime()
      return sortOrder === 'newest' ? tb - ta : ta - tb
    })
    setRegistrations(filtered)
  }, [allRegistrations, responseFilter, typeFilter, sortOrder, searchQuery])

  async function fetchRegistrations() {
    try {
      setLoading(true)
      const { data, error } = await supabase.from('tour_registrations').select('*')
      if (error) throw error

      let rows = data || []
      const memberIds = [...new Set(rows.map(r => r.member_id).filter(Boolean))]
      let memberMap = new Map()
      if (memberIds.length) {
        const { data: members, error: membersError } = await supabase
          .from('members').select('id, full_name, email, personal_email, professional_email, phone_number, designation, company, itlc_chapter_name')
          .in('id', memberIds)
        if (membersError) throw membersError
        memberMap = new Map((members || []).map(m => [m.id, m]))
      }

      rows = rows.map(r => ({ ...r, member: r.member_id ? memberMap.get(r.member_id) || null : null, rooms: safeParseRooms(r.rooms_json) }))
      setAllRegistrations(rows)
    } catch (err) {
      console.error('Error fetching tour registrations:', err)
    } finally {
      setLoading(false)
    }
  }

  async function updatePaymentStatus(id, paymentStatus) {
    try {
      const res = await fetch(`${API_URL}/tour-registrations/${id}/payment-status`, {
        method: 'PATCH',
        headers: authHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ paymentStatus })
      })
      const data = await res.json()
      if (!res.ok) throw new Error(data.error || 'Unable to update payment status.')
      setAllRegistrations(current => current.map(r => (r.id === id ? { ...r, payment_status: paymentStatus } : r)))
    } catch (err) {
      console.error('Error updating payment status:', err)
      alert(err.message || 'Unable to update payment status.')
    }
  }

  const stats = {
    total: allRegistrations.length,
    accepted: allRegistrations.filter(r => r.response === 'accepted').length,
    declined: allRegistrations.filter(r => r.response === 'declined').length,
    guests: allRegistrations.filter(r => r.is_guest).length,
    totalCollected: allRegistrations.filter(r => r.payment_status === 'paid').reduce((sum, r) => sum + Number(r.total_amount || 0), 0),
    people: allRegistrations.filter(r => r.response === 'accepted').reduce((c, r) => {
      const rc = registrationCounts(r.rooms)
      c.adult += rc.adult
      c.kids += rc.child_with_bed + rc.child_without_bed + rc.child_below6
      return c
    }, { adult: 0, kids: 0 })
  }

  function handleExport() {
    if (!registrations.length) { alert('No registrations to export.'); return }
    const headers = ['Name', 'Type', 'Phone', 'Personal Email', 'Professional Email', 'Company', 'Designation', 'ITLC Member Referred By', 'Response', 'Rooms', 'Payment Status', 'Payment Slip', 'Amount (INR)', 'Special Requirements', 'Registered At']
    const rows = registrations.map(r => {
      const isGuest = !!r.is_guest
      return [
        r.participant_name || r.member?.full_name || 'N/A',
        isGuest ? 'Guest' : 'Member',
        r.participant_phone || 'N/A',
        isGuest ? 'N/A' : (r.member?.personal_email || r.member?.email || 'N/A'),
        isGuest ? 'N/A' : (r.member?.professional_email || 'N/A'),
        isGuest ? (r.guest_company || 'N/A') : (r.member?.company || 'N/A'),
        isGuest ? (r.guest_designation || 'N/A') : (r.member?.designation || 'N/A'),
        isGuest ? (r.guest_itlc_member_name || 'N/A') : 'N/A',
        (r.response || 'pending').toUpperCase(),
        (r.rooms || []).map((room, i) => `Room ${i + 1}: ${roomSummary(room)}`).join(' | '),
        (r.payment_status || 'not_required').toUpperCase(),
        r.payment_slip_url || 'N/A',
        r.total_amount || 0,
        r.special_requirements || '',
        r.created_at ? new Date(r.created_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'N/A'
      ]
    })
    const csv = [headers.join(','), ...rows.map(row => row.map(v => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))].join('\r\n')
    const blob = new Blob([new Uint8Array([0xEF, 0xBB, 0xBF]), csv], { type: 'text/csv;charset=utf-8;' })
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = `tour-registrations-${responseFilter}-${typeFilter}.csv`
    link.style.visibility = 'hidden'
    document.body.appendChild(link)
    link.click()
    document.body.removeChild(link)
  }

  return (
    <div className="min-h-screen w-full flex flex-col bg-slate-50 dark:bg-slate-900 pb-24">
      <header className="sticky top-0 z-20 bg-white/80 dark:bg-slate-900/80 backdrop-blur-md px-4 sm:px-6 py-4 border-b border-slate-200 dark:border-slate-800">
        <div className="flex items-center justify-between max-w-7xl mx-auto">
          <div className="flex items-center gap-3">
            <button onClick={() => navigate(-1)} className="flex items-center justify-center size-10 rounded-full bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-300 transition-colors">
              <span className="material-symbols-outlined">arrow_back</span>
            </button>
            <div>
              <h2 className="text-lg sm:text-xl font-bold leading-tight tracking-tight text-slate-900 dark:text-white">Tour Registrations</h2>
              <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400">Elixir Woods Tour</p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button onClick={() => navigate('/admin/tour-pricing')} className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 hover:bg-slate-200 text-slate-700 dark:text-slate-300 text-xs font-bold border border-slate-200 dark:border-slate-700 transition-all active:scale-95">
              <span className="material-symbols-outlined text-base">payments</span>
              <span className="hidden sm:inline">Pricing</span>
            </button>
            <div className="relative" ref={exportRef}>
              <button onClick={handleExport} className="flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-50 dark:bg-emerald-900/20 hover:bg-emerald-100 text-emerald-700 dark:text-emerald-400 text-xs font-bold border border-emerald-200 dark:border-emerald-800 transition-all active:scale-95">
                <span className="material-symbols-outlined text-base">table_view</span>
                <span className="hidden sm:inline">Export ({registrations.length})</span>
              </button>
            </div>
          </div>
        </div>
      </header>

      <div className="max-w-5xl mx-auto w-full px-4 sm:px-6 py-6 space-y-5">
        <section className="grid grid-cols-2 sm:grid-cols-5 gap-3">
          <div className="bg-white dark:bg-slate-900 p-3 rounded-xl border border-slate-200 dark:border-slate-800">
            <p className="text-[10px] uppercase font-bold tracking-wider text-slate-500">Total</p>
            <p className="text-xl font-bold">{stats.total}</p>
          </div>
          <div className="bg-emerald-50 dark:bg-emerald-900/20 p-3 rounded-xl border border-emerald-200 dark:border-emerald-800">
            <p className="text-[10px] uppercase font-bold tracking-wider text-emerald-700">Accepted</p>
            <p className="text-xl font-bold text-emerald-700 dark:text-emerald-300">{stats.accepted}</p>
          </div>
          <div className="bg-rose-50 dark:bg-rose-900/20 p-3 rounded-xl border border-rose-200 dark:border-rose-800">
            <p className="text-[10px] uppercase font-bold tracking-wider text-rose-700">Declined</p>
            <p className="text-xl font-bold text-rose-700 dark:text-rose-300">{stats.declined}</p>
          </div>
          <div className="bg-blue-50 dark:bg-blue-900/20 p-3 rounded-xl border border-blue-200 dark:border-blue-800">
            <p className="text-[10px] uppercase font-bold tracking-wider text-blue-700">Guests</p>
            <p className="text-xl font-bold text-blue-700 dark:text-blue-300">{stats.guests}</p>
          </div>
          <div className="bg-slate-100 dark:bg-slate-800 p-3 rounded-xl border border-slate-200 dark:border-slate-700">
            <p className="text-[10px] uppercase font-bold tracking-wider text-slate-500">Collected</p>
            <p className="text-lg font-bold">₹{stats.totalCollected.toLocaleString('en-IN')}</p>
          </div>
          <div className="bg-indigo-50 dark:bg-indigo-900/20 p-3 rounded-xl border border-indigo-200 dark:border-indigo-800">
            <p className="text-[10px] uppercase font-bold tracking-wider text-indigo-700">Adults</p>
            <p className="text-xl font-bold text-indigo-700 dark:text-indigo-300">{stats.people.adult}</p>
          </div>
          <div className="bg-amber-50 dark:bg-amber-900/20 p-3 rounded-xl border border-amber-200 dark:border-amber-800">
            <p className="text-[10px] uppercase font-bold tracking-wider text-amber-700">Kids</p>
            <p className="text-xl font-bold text-amber-700 dark:text-amber-300">{stats.people.kids}</p>
          </div>
        </section>

        <section className="bg-white dark:bg-slate-900 p-4 rounded-2xl border border-slate-200 dark:border-slate-800 space-y-3">
          <input
            value={searchQuery}
            onChange={e => setSearchQuery(e.target.value)}
            placeholder="Search by name or phone…"
            className="w-full rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-3 py-2 text-sm outline-none focus:border-emerald-600"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex gap-2 overflow-x-auto no-scrollbar">
              {[['all', 'All'], ['accepted', 'Accepted'], ['declined', 'Declined']].map(([val, label]) => (
                <button key={val} onClick={() => setResponseFilter(val)} className={`flex h-8 shrink-0 items-center justify-center rounded-full px-4 text-xs font-medium ${responseFilter === val ? 'bg-primary text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700'}`}>{label}</button>
              ))}
              {[['member', 'Members'], ['guest', 'Guests']].map(([val, label]) => (
                <button key={val} onClick={() => setTypeFilter(typeFilter === val ? 'all' : val)} className={`flex h-8 shrink-0 items-center justify-center rounded-full px-4 text-xs font-medium ${typeFilter === val ? 'bg-blue-600 text-white' : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-400 border border-slate-200 dark:border-slate-700'}`}>{label}</button>
              ))}
            </div>
            <button onClick={() => setSortOrder(prev => prev === 'newest' ? 'oldest' : 'newest')} className="flex items-center gap-1.5 h-8 px-3.5 rounded-full bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border border-slate-200 dark:border-slate-700 text-xs font-bold">
              <span className="material-symbols-outlined text-sm text-primary">swap_vert</span>
              {sortOrder === 'newest' ? 'Newest First' : 'Oldest First'}
            </button>
          </div>
        </section>

        <section>
          {loading ? (
            <div className="text-center py-8 text-sm text-slate-500">Loading registrations…</div>
          ) : registrations.length === 0 ? (
            <div className="text-center py-8 text-sm text-slate-500">No registrations found</div>
          ) : (
            registrations.map(r => {
              const isGuest = !!r.is_guest
              const displayName = r.participant_name || r.member?.full_name || 'Unknown'
              const company = isGuest ? r.guest_company : r.member?.company
              const designation = isGuest ? r.guest_designation : r.member?.designation
              return (
                <div key={r.id} className="flex flex-col gap-3 bg-white dark:bg-slate-900/50 p-4 rounded-xl border border-slate-200 dark:border-slate-800 shadow-xs mb-3">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-3 flex-1 min-w-0">
                      <div className={`flex items-center justify-center rounded-full h-11 w-11 text-white font-bold shadow-md flex-shrink-0 ${isGuest ? 'bg-gradient-to-br from-blue-500 to-cyan-600' : 'bg-gradient-to-br from-primary to-purple-600'}`}>
                        {displayName.charAt(0).toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <p className="font-bold text-slate-900 dark:text-white truncate">{displayName}</p>
                          {isGuest && <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-400 flex-shrink-0">GUEST</span>}
                        </div>
                        {(designation || company) && <p className="text-xs text-slate-600 dark:text-slate-400 truncate">{[designation, company].filter(Boolean).join(' • ')}</p>}
                        {isGuest && r.guest_itlc_member_name && <p className="text-xs text-slate-500 truncate">Invited by: {r.guest_itlc_member_name}</p>}
                        <p className="text-xs text-slate-500">{r.participant_phone}</p>
                      </div>
                    </div>
                    <div className="flex flex-col items-end gap-1 flex-shrink-0">
                      <span className={`text-[10px] font-bold px-2 py-1 rounded ${r.response === 'accepted' ? 'bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400' : 'bg-rose-100 dark:bg-rose-900/30 text-rose-700 dark:text-rose-400'}`}>
                        {(r.response || 'pending').toUpperCase()}
                      </span>
                      {r.response === 'accepted' && (
                        <span className="text-[10px] font-bold px-2 py-1 rounded bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300">
                          ₹{Number(r.total_amount || 0).toLocaleString('en-IN')}
                        </span>
                      )}
                      {r.response === 'accepted' && (
                        <span className={`text-[10px] font-bold px-2 py-1 rounded ${r.payment_status === 'paid' ? 'bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-400' : r.payment_status === 'rejected' ? 'bg-rose-100 dark:bg-rose-900/30 text-rose-700 dark:text-rose-400' : 'bg-amber-100 dark:bg-amber-900/30 text-amber-700 dark:text-amber-400'}`}>
                          {r.payment_status === 'paid' ? 'PAID' : r.payment_status === 'rejected' ? 'PAYMENT REJECTED' : 'PENDING VERIFICATION'}
                        </span>
                      )}
                    </div>
                  </div>

                  {r.response === 'accepted' && (
                    <div className="flex items-center gap-2 flex-wrap">
                      {r.payment_slip_url
                        ? <a href={r.payment_slip_url} target="_blank" rel="noreferrer" className="text-xs font-semibold text-blue-700 dark:text-blue-400 hover:underline">View payment slip</a>
                        : <span className="text-xs text-slate-400">No payment slip uploaded</span>}
                      {r.payment_status !== 'paid' && (
                        <button type="button" onClick={() => updatePaymentStatus(r.id, 'paid')} className="text-[11px] font-bold px-2 py-1 rounded bg-emerald-600 text-white hover:bg-emerald-700">Mark Paid</button>
                      )}
                      {r.payment_status !== 'rejected' && (
                        <button type="button" onClick={() => updatePaymentStatus(r.id, 'rejected')} className="text-[11px] font-bold px-2 py-1 rounded bg-rose-600 text-white hover:bg-rose-700">Reject</button>
                      )}
                    </div>
                  )}

                  {r.response === 'accepted' && (r.rooms || []).length > 0 && (() => {
                    const totals = registrationCounts(r.rooms)
                    return (
                    <div className="bg-slate-50 dark:bg-slate-800/50 rounded-lg p-3 text-xs space-y-2">
                      <div className="flex flex-wrap gap-1.5">
                        {totals.adult > 0 && <span className="rounded-full bg-indigo-100 dark:bg-indigo-900/40 text-indigo-700 dark:text-indigo-300 px-2 py-0.5 font-semibold">{totals.adult} Adult{totals.adult > 1 ? 's' : ''}</span>}
                        {totals.child_with_bed > 0 && <span className="rounded-full bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 px-2 py-0.5 font-semibold">{totals.child_with_bed} Child (6-12y, with bed)</span>}
                        {totals.child_without_bed > 0 && <span className="rounded-full bg-amber-100 dark:bg-amber-900/40 text-amber-700 dark:text-amber-300 px-2 py-0.5 font-semibold">{totals.child_without_bed} Child (6-12y, without bed)</span>}
                        {totals.child_below6 > 0 && <span className="rounded-full bg-emerald-100 dark:bg-emerald-900/40 text-emerald-700 dark:text-emerald-300 px-2 py-0.5 font-semibold">{totals.child_below6} Child (&lt;6y)</span>}
                      </div>
                      {r.rooms.map((room, i) => (
                        <div key={i}>
                          <p className="font-semibold text-slate-700 dark:text-slate-300">
                            Room {i + 1} • {room.shareMode === 'family' ? 'Family Occupancy' : room.shareMode === 'single' ? 'Single Occupancy' : 'Shared Stay'}
                          </p>
                          <p className="text-slate-500 dark:text-slate-400">{roomSummary(room)}</p>
                        </div>
                      ))}
                    </div>
                    )
                  })()}

                  {r.special_requirements && (
                    <p className="text-xs text-slate-500 dark:text-slate-400 italic">"{r.special_requirements}"</p>
                  )}

                  <div className="flex items-center gap-2 text-[11px] text-slate-500 dark:text-slate-500 pt-2 border-t border-slate-200 dark:border-slate-700">
                    <span className="material-symbols-outlined text-xs">schedule</span>
                    <span>Registered: {r.created_at ? new Date(r.created_at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : 'N/A'}</span>
                  </div>
                </div>
              )
            })
          )}
        </section>
      </div>

      <BottomNav />
    </div>
  )
}
