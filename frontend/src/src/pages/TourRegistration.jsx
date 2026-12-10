import { useState, useEffect } from 'react'
import { supabase } from '../lib/supabase'
import ForgotPinModal from '../components/ForgotPinModal'

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api'
const SHARING_TYPES = {
  single: { label: 'Single Occupancy', maxAdults: 1 },
  double: { label: 'Double Sharing', maxAdults: 2 },
  triple: { label: 'Triple Sharing', maxAdults: 3 },
  four: { label: 'Four Sharing', maxAdults: 4 }
}
const OCCUPANT_TYPES = {
  adult: { label: 'Adult' },
  child_with_bed: { label: 'Child (6-12 years, with bed)' },
  child_without_bed: { label: 'Child (6-12 years, without bed)' },
  child_below6: { label: 'Child (below 6 years)' }
}
const DEFAULT_RATES = {
  single: 5500, double: 3750, triple: 3000, four: 2900,
  childWithBed: 2200, childWithoutBed: 1800
}
function ratesFor(pricing, isGuest) {
  const p = pricing?.[isGuest ? 'guest' : 'member']
  if (!p) return DEFAULT_RATES
  return { ...p.sharingRates, childWithBed: p.childWithBedRate, childWithoutBed: p.childWithoutBedRate }
}
const MAX_FAMILY_OCCUPANTS = 5
const MAX_PER_ROOM_COUNT = 20
const MAX_ROOM_COUNT = 20
const blankOccupant = (type = 'adult') => ({ name: '', type, mobileNumber: '' })
const blankRoom = () => ({ sharingType: '', shareMode: 'family', occupants: [blankOccupant()] })
const blankForm = { participantName: '', participantPhone: '', specialRequirements: '' }
const blankGuest = { name: '', phone: '', age: '', company: '', designation: '' }
const money = amount => `₹${Number(amount).toLocaleString('en-IN')}`

function occupantCounts(occupants) {
  const counts = { adult: 0, child_with_bed: 0, child_without_bed: 0, child_below6: 0 }
  for (const o of occupants) if (counts[o.type] !== undefined) counts[o.type] += 1
  return counts
}

function roomValidationError(room) {
  if (!room.sharingType) return 'Select a sharing type.'
  const sharing = SHARING_TYPES[room.sharingType]
  const occupants = room.occupants || []
  if (occupants.length === 0) return 'At least one occupant is required.'
  if (room.shareMode === 'family' && occupants.length > MAX_FAMILY_OCCUPANTS) return `A maximum of ${MAX_FAMILY_OCCUPANTS} persons (including children) is allowed per room.`
  for (let i = 0; i < occupants.length; i++) {
    const o = occupants[i]
    if (!o.name || !o.name.trim()) return `Occupant ${i + 1}: enter a name.`
    if (room.shareMode === 'members' && o.type !== 'adult') return `Occupant ${i + 1}: only adults can share a room under this option.`
    if (room.shareMode === 'members' && i > 0 && (o.mobileNumber || '').replace(/\D/g, '').length < 10) return `Occupant ${i + 1}: enter their registered ITLC mobile number.`
  }
  const counts = occupantCounts(occupants)
  if (counts.adult < 1) return 'At least 1 adult is required.'
  if (counts.adult > sharing.maxAdults) return `${sharing.label} allows a maximum of ${sharing.maxAdults} adult(s). Reduce the adult count or choose a different sharing type.`
  return ''
}

function safeParseRooms(raw) {
  try { return JSON.parse(raw) } catch { return null }
}

function normalizeRoom(room) {
  return { ...room, occupants: (room.occupants || []).map(o => ({ ...o, name: (o.name || '').trim() })) }
}

function roomCost(room, rates) {
  const sharing = SHARING_TYPES[room.sharingType]
  if (!sharing || roomValidationError(room)) return 0
  const counts = occupantCounts(room.occupants || [])
  return counts.adult * rates[room.sharingType] + counts.child_with_bed * rates.childWithBed + counts.child_without_bed * rates.childWithoutBed
}

export default function TourRegistration() {
  const [step, setStep] = useState('start')
  const [isGuest, setIsGuest] = useState(false)
  const [guest, setGuest] = useState(blankGuest)
  const [phone, setPhone] = useState('')
  const [pin, setPin] = useState('')
  const [member, setMember] = useState(null)
  const [saved, setSaved] = useState(null)
  const [form, setForm] = useState(blankForm)
  const [rooms, setRooms] = useState([blankRoom()])
  const [response, setResponse] = useState('accepted')
  const [busy, setBusy] = useState(false)
  const [paymentInProgress, setPaymentInProgress] = useState(false)
  const [error, setError] = useState('')
  const [forgotOpen, setForgotOpen] = useState(false)
  const [overflowPrompt, setOverflowPrompt] = useState(null)
  const [dismissedOverflow, setDismissedOverflow] = useState({})
  const [pricing, setPricing] = useState(null)

  useEffect(() => {
    fetch(`${API_URL}/tour-pricing`).then(r => r.ok ? r.json() : null).then(data => data && setPricing(data)).catch(() => {})
  }, [])

  const rates = ratesFor(pricing, isGuest)

  useEffect(() => {
    if (rooms.length >= MAX_ROOM_COUNT) return
    for (let ri = 0; ri < rooms.length; ri++) {
      const err = roomValidationError(rooms[ri])
      if (err && rooms[ri].shareMode === 'family' && err.includes('maximum of') && err.includes('adult')) {
        if (dismissedOverflow[ri] !== err) {
          setOverflowPrompt({ roomIndex: ri, message: err })
        }
        return
      }
    }
  }, [rooms])

  function enterRoomsFor(displayName) {
    setRooms([{ ...blankRoom(), occupants: [{ name: displayName, type: 'adult', mobileNumber: '' }] }])
  }

  async function verifyPhone(e) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      const digits = phone.replace(/\D/g, '')
      if (digits.length < 10) throw new Error('Enter the mobile number registered with ITLC.')
      const suffix = digits.slice(-10)
      const { data, error: queryError } = await supabase.from('members').select('*')
        .or(`phone_number.like.%${suffix}%,professional_phone.like.%${suffix}%,personal_phone.like.%${suffix}%`)
        .limit(1).maybeSingle()
      if (queryError) throw queryError
      if (!data) throw new Error('No ITLC member was found with that mobile number.')
      setMember(data)
      setStep(data.login_pin ? 'pin' : 'set-pin')
    } catch (err) {
      setError(err.message || 'Could not verify this mobile number.')
    } finally {
      setBusy(false)
    }
  }

  async function loadMemberRegistration(foundMember) {
    const { data, error: queryError } = await supabase.from('tour_registrations').select('*').eq('member_id', foundMember.id).maybeSingle()
    if (queryError) throw queryError
    setSaved(data)
    const rawRooms = data?.rooms_json
    const savedRooms = Array.isArray(rawRooms) ? rawRooms : (typeof rawRooms === 'string' ? safeParseRooms(rawRooms) : null)
    if (savedRooms && savedRooms.length && savedRooms[0].occupants) {
      setRooms(savedRooms.map(r => ({
        sharingType: r.sharingType || '',
        shareMode: r.shareMode === 'members' ? 'members' : 'family',
        occupants: r.occupants.map(o => ({ name: o.name || '', type: o.type || 'adult', mobileNumber: o.mobileNumber || '' }))
      })))
    } else {
      enterRoomsFor(foundMember.full_name || '')
    }
    setForm({
      participantName: data?.participant_name || foundMember.full_name || '',
      participantPhone: data?.participant_phone || foundMember.phone_number || '',
      specialRequirements: data?.special_requirements || ''
    })
    setResponse(data?.response === 'declined' ? 'declined' : 'accepted')
    setStep('form')
  }

  function moveOverflowToNewRoom(roomIndex) {
    setRooms(current => {
      if (current.length >= MAX_ROOM_COUNT) return current
      const room = current[roomIndex]
      const sharing = SHARING_TYPES[room.sharingType]
      const maxAdults = sharing?.maxAdults || 1
      const occupants = room.occupants || []
      let adultsSeen = 0
      const kept = []
      const overflow = []
      occupants.forEach((o, i) => {
        if (i === 0) { kept.push(o); adultsSeen += 1; return }
        if (o.type === 'adult') {
          adultsSeen += 1
          if (adultsSeen > maxAdults) { overflow.push(o); return }
        }
        kept.push(o)
      })
      if (!overflow.length) return [...current, blankRoom()]
      const updated = current.map((r, ri) => (ri !== roomIndex ? r : { ...r, occupants: kept }))
      const newRoom = { ...blankRoom(), shareMode: room.shareMode, occupants: overflow }
      return [...updated, newRoom]
    })
  }

  function confirmOverflowPrompt() {
    if (!overflowPrompt) return
    moveOverflowToNewRoom(overflowPrompt.roomIndex)
    setDismissedOverflow(d => ({ ...d, [overflowPrompt.roomIndex]: null }))
    setOverflowPrompt(null)
  }

  function dismissOverflowPrompt() {
    if (!overflowPrompt) return
    setDismissedOverflow(d => ({ ...d, [overflowPrompt.roomIndex]: overflowPrompt.message }))
    setOverflowPrompt(null)
  }

  function removeRoom(roomIndex) {
    setRooms(current => current.length <= 1 ? current : current.filter((_, ri) => ri !== roomIndex))
  }

  function updateOccupant(roomIndex, occupantIndex, field, value) {
    setRooms(current => current.map((r, ri) => ri !== roomIndex ? r : {
      ...r, occupants: r.occupants.map((o, oi) => oi !== occupantIndex ? o : { ...o, [field]: value })
    }))
  }

  function addOccupant(roomIndex) {
    setRooms(current => current.map((r, ri) => {
      if (ri !== roomIndex) return r
      const cap = r.shareMode === 'members' ? (SHARING_TYPES[r.sharingType]?.maxAdults || MAX_PER_ROOM_COUNT) : MAX_PER_ROOM_COUNT
      if (r.occupants.length >= cap) return r
      return { ...r, occupants: [...r.occupants, blankOccupant('adult')] }
    }))
  }

  function removeOccupant(roomIndex, occupantIndex) {
    setRooms(current => current.map((r, ri) => ri !== roomIndex ? r : {
      ...r, occupants: r.occupants.filter((_, oi) => oi !== occupantIndex)
    }))
  }

  function capOccupantsToMaxAdults(occupants, maxAdults) {
    const adults = occupants.map((o, i) => (i === 0 ? o : { ...o, type: 'adult' }))
    return adults.length > maxAdults ? adults.slice(0, maxAdults) : adults
  }

  function setRoomField(roomIndex, field, value) {
    setRooms(current => current.map((r, ri) => {
      if (ri !== roomIndex) return r
      if (field === 'shareMode' && value === 'members') {
        const maxAdults = SHARING_TYPES[r.sharingType]?.maxAdults || MAX_PER_ROOM_COUNT
        return { ...r, shareMode: value, occupants: capOccupantsToMaxAdults(r.occupants, maxAdults) }
      }
      if (field === 'shareMode' && value === 'family' && r.sharingType === 'single') {
        return { ...r, shareMode: value, sharingType: '' }
      }
      if (field === 'sharingType' && r.shareMode === 'members') {
        const maxAdults = SHARING_TYPES[value]?.maxAdults || MAX_PER_ROOM_COUNT
        return { ...r, sharingType: value, occupants: capOccupantsToMaxAdults(r.occupants, maxAdults) }
      }
      return { ...r, [field]: value }
    }))
  }

  async function verifyPin(e) {
    e.preventDefault()
    setError('')
    if (!/^\d{4}$/.test(pin)) return setError('Enter your 4-digit login PIN.')
    if (member.login_pin !== pin) return setError('The PIN does not match. Please try again.')
    setBusy(true)
    try { await loadMemberRegistration(member) }
    catch (err) { setError(err.message || 'Could not load your tour registration.') }
    finally { setBusy(false) }
  }

  function submitGuestInfo(e) {
    e.preventDefault()
    setError('')
    const digits = guest.phone.replace(/\D/g, '')
    if (!guest.name.trim()) return setError('Enter your full name.')
    if (digits.length < 10) return setError('Enter a valid mobile number.')
    const age = Number(guest.age)
    if (!Number.isInteger(age) || age <= 0 || age >= 120) return setError('Enter a valid age.')
    if (!guest.company.trim()) return setError('Enter your company name.')
    if (!guest.designation.trim()) return setError('Enter your designation.')
    setForm({ participantName: guest.name.trim(), participantPhone: guest.phone.trim(), specialRequirements: '' })
    enterRoomsFor(guest.name.trim())
    setStep('form')
  }

  async function saveRegistration(e) {
    e.preventDefault()
    setBusy(true)
    setError('')
    try {
      if (!form.participantName.trim() || !form.participantPhone.trim()) throw new Error('Participant name and mobile number are required.')
      if (response === 'declined') {
        await persistRegistration(null)
        return
      }
      if (rooms.length === 0) throw new Error('At least one room is required.')
      const normalizedRooms = rooms.map(normalizeRoom).map((r, ri) => (ri !== 0 ? r : {
        ...r, occupants: r.occupants.map((o, i) => (i === 0 ? { ...o, name: form.participantName.trim(), type: 'adult' } : o))
      }))
      for (let i = 0; i < normalizedRooms.length; i++) {
        const roomError = roomValidationError(normalizedRooms[i])
        if (roomError) throw new Error(`Room ${i + 1}: ${roomError}`)
      }
      if (totalAmount <= 0) throw new Error('The payment amount must be greater than zero.')

      const razorpayKey = import.meta.env.VITE_RAZORPAY_KEY_ID || ''
      if (import.meta.env.DEV && (!razorpayKey || razorpayKey === 'rzp_test_your_key_here')) {
        await persistRegistration(null, normalizedRooms)
        return
      }

      if (!await loadRazorpay()) throw new Error('Unable to load Razorpay. Check your internet connection and try again.')
      setBusy(false)
      setPaymentInProgress(true)
      const outcome = await new Promise(resolve => {
        const checkout = new window.Razorpay({
          key: razorpayKey,
          amount: Math.round(totalAmount * 100), currency: 'INR',
          name: 'IT Leaders Community', description: 'Elixir Woods Tour Registration',
          prefill: { name: form.participantName, contact: form.participantPhone, email: member?.email || '' },
          theme: { color: '#24513a' }, handler: payment => resolve({ status: 'paid', payment }),
          modal: { ondismiss: () => resolve({ status: 'cancelled', message: 'Payment was cancelled.' }) }
        })
        checkout.on('payment.failed', event => resolve({ status: 'failed', message: event.error?.description || 'Payment failed.' }))
        checkout.open()
      })
      if (outcome.status !== 'paid' || !outcome.payment?.razorpay_payment_id) {
        await persistRegistration(null, normalizedRooms, outcome.status === 'cancelled' ? 'cancelled' : 'failed')
        throw new Error(`${outcome.message || 'Payment did not complete.'} Your registration was saved as unpaid — you can retry payment later.`)
      }
      await persistRegistration(outcome.payment, normalizedRooms, 'paid')
    } catch (err) {
      setError(err.message || 'Unable to save your response.')
    } finally { setBusy(false); setPaymentInProgress(false) }
  }

  async function persistRegistration(payment, roomsForSave = rooms, paymentStatus = payment ? 'paid' : 'not_required') {
    const result = await fetch(`${API_URL}/tour-registrations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        memberId: isGuest ? null : member.id,
        isGuest,
        guestAge: isGuest ? Number(guest.age) : undefined,
        guestCompany: isGuest ? guest.company.trim() : undefined,
        guestDesignation: isGuest ? guest.designation.trim() : undefined,
        response, ...form,
        rooms: roomsForSave.map(normalizeRoom),
        paymentId: payment?.razorpay_payment_id || null,
        paymentStatus
      })
    })
    const data = await result.json()
    if (!result.ok) throw new Error(data.error || 'Unable to save your response.')
    setSaved(data)
    if (paymentStatus === 'paid' || paymentStatus === 'not_required') setStep('complete')
  }

  function loadRazorpay() {
    if (window.Razorpay) return Promise.resolve(true)
    return new Promise(resolve => {
      const script = document.createElement('script')
      script.src = 'https://checkout.razorpay.com/v1/checkout.js'
      script.onload = () => resolve(true)
      script.onerror = () => resolve(false)
      document.body.appendChild(script)
    })
  }

  const inputClass = 'w-full rounded-xl border border-slate-200 bg-white px-4 py-3 text-slate-800 outline-none transition focus:border-blue-600 focus:ring-4 focus:ring-blue-100'
  const labelClass = 'mb-2 block text-sm font-semibold text-slate-700'
  const totalAmount = response === 'accepted' ? rooms.reduce((sum, r) => sum + roomCost(r, rates), 0) : 0
  const setField = (name, value) => setForm(current => ({ ...current, [name]: value }))
  const displayName = isGuest ? guest.name : member?.full_name

  return (
    <main className="min-h-screen bg-[#f3f6fa] px-4 py-8 text-slate-800 sm:py-12">
      <div className="mx-auto max-w-3xl">
        <header className="mb-6 flex items-center gap-3 rounded-2xl bg-white px-5 py-4 shadow-sm">
          <img src="/itlc-logo.svg" alt="ITLC" className="h-12 w-12 object-contain" />
          <div><p className="text-xs font-bold uppercase tracking-[0.2em] text-blue-700">IT Leaders Community</p><h1 className="text-lg font-bold">Tour Registration</h1></div>
        </header>

        <section className="overflow-hidden rounded-3xl bg-white shadow-xl shadow-slate-200/70">
          <div className="bg-gradient-to-r from-[#102c59] to-[#1767a8] px-6 py-8 text-white sm:px-10">
            <p className="text-sm font-semibold uppercase tracking-[0.18em] text-sky-200">Trip Registration</p>
            <h2 className="mt-2 text-3xl font-bold sm:text-4xl" style={{ fontFamily: 'Georgia, serif' }}>Elixir Woods</h2>
            <p className="mt-2 text-sm leading-6 text-blue-100">Munnar, Kerala<br />Near Letchmi Tea Estate – 685565</p>
          </div>

          <div className="p-6 sm:p-10">
            {error && <div role="alert" className="mb-5 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</div>}

            {step === 'start' && <div className="space-y-5">
              <h3 className="text-lg font-bold">Are you an ITLC Member or a Guest?</h3>
              <div className="space-y-3">
                <button type="button" className="flex w-full items-center justify-between rounded-xl border border-slate-200 p-4 text-left hover:border-blue-600 hover:bg-blue-50" onClick={() => { setIsGuest(false); setError(''); setStep('phone') }}>
                  <span><strong className="block">ITLC Member</strong><small className="text-slate-500">Verify with your registered mobile number and PIN.</small></span>
                </button>
                <button type="button" className="flex w-full items-center justify-between rounded-xl border border-slate-200 p-4 text-left hover:border-blue-600 hover:bg-blue-50" onClick={() => { setIsGuest(true); setError(''); setStep('guest-info') }}>
                  <span><strong className="block">Guest</strong><small className="text-slate-500">Not an ITLC member. Provide your details to register.</small></span>
                </button>
              </div>
            </div>}

            {step === 'guest-info' && <form onSubmit={submitGuestInfo} className="space-y-5">
              <h3 className="text-lg font-bold">Guest Details</h3>
              <div><label className={labelClass}>Full Name *</label><input className={inputClass} value={guest.name} onChange={e => setGuest(g => ({ ...g, name: e.target.value }))} required placeholder="Enter your full name" /></div>
              <div><label className={labelClass}>Mobile Number *</label><input className={inputClass} type="tel" value={guest.phone} onChange={e => setGuest(g => ({ ...g, phone: e.target.value }))} required placeholder="Enter mobile number" /></div>
              <div><label className={labelClass}>Age *</label><input className={inputClass} type="number" min="1" max="119" value={guest.age} onChange={e => setGuest(g => ({ ...g, age: e.target.value }))} required placeholder="Enter your age" /></div>
              <div><label className={labelClass}>Company *</label><input className={inputClass} value={guest.company} onChange={e => setGuest(g => ({ ...g, company: e.target.value }))} required placeholder="Enter your company name" /></div>
              <div><label className={labelClass}>Designation *</label><input className={inputClass} value={guest.designation} onChange={e => setGuest(g => ({ ...g, designation: e.target.value }))} required placeholder="Enter your designation" /></div>
              <button disabled={busy} className="w-full rounded-xl bg-blue-800 px-5 py-3.5 font-semibold text-white transition hover:bg-blue-900 disabled:opacity-60">Continue</button>
              <button type="button" className="block w-full text-center text-sm text-slate-500" onClick={() => { setStep('start'); setError('') }}>Back</button>
            </form>}

            {step === 'phone' && <form onSubmit={verifyPhone} className="space-y-5">
              <div><label className={labelClass}>Registered mobile number</label><input className={inputClass} type="tel" autoComplete="tel" value={phone} onChange={e => setPhone(e.target.value)} placeholder="Enter your ITLC registered number" required /></div>
              <button disabled={busy} className="w-full rounded-xl bg-blue-800 px-5 py-3.5 font-semibold text-white transition hover:bg-blue-900 disabled:opacity-60">{busy ? 'Checking member…' : 'Continue'}</button>
              <button type="button" className="block w-full text-center text-sm text-slate-500" onClick={() => { setStep('start'); setError('') }}>Back</button>
            </form>}

            {step === 'pin' && <form onSubmit={verifyPin} className="space-y-5">
              <p className="text-slate-600">Welcome, <strong className="text-slate-900">{member.full_name}</strong>. Enter your member login PIN to continue.</p>
              <div><label className={labelClass}>4-digit login PIN</label><input className={`${inputClass} text-center text-xl tracking-[0.5em]`} type="password" inputMode="numeric" maxLength={4} value={pin} onChange={e => /^\d*$/.test(e.target.value) && setPin(e.target.value)} placeholder="••••" required /></div>
              <button disabled={busy} className="w-full rounded-xl bg-blue-800 px-5 py-3.5 font-semibold text-white hover:bg-blue-900 disabled:opacity-60">{busy ? 'Verifying…' : 'Verify PIN'}</button>
              <div className="flex flex-col items-center gap-3 text-sm"><button type="button" className="font-semibold text-blue-700 hover:underline" onClick={() => setForgotOpen(true)}>Forgot or need to set your PIN?</button><button type="button" className="text-slate-500 hover:text-slate-800" onClick={() => { setStep('phone'); setPin(''); setError('') }}>Use another mobile number</button></div>
            </form>}

            {step === 'set-pin' && <div className="space-y-4 text-center"><h3 className="text-xl font-bold">Set up your member PIN</h3><p className="text-sm leading-6 text-slate-600">This account does not have a login PIN yet. Set one to verify your identity and continue.</p><button className="rounded-xl bg-blue-800 px-5 py-3 font-semibold text-white" onClick={() => setForgotOpen(true)}>Set my PIN</button><button className="block w-full text-sm text-slate-500" onClick={() => setStep('phone')}>Use another mobile number</button></div>}

            {step === 'form' && <form onSubmit={saveRegistration} className="space-y-6">
              <section className="space-y-8 border-b border-slate-100 pb-8">
                <div><SectionTitle number="01" title="Participant Details" /><div className="mt-5 space-y-4"><div><label className={labelClass}>Full Name *</label><input className={inputClass} value={form.participantName} onChange={e => setField('participantName', e.target.value)} required placeholder="Enter your full name" /></div><div><label className={labelClass}>Mobile Number *</label><input className={inputClass} type="tel" value={form.participantPhone} onChange={e => setField('participantPhone', e.target.value)} required placeholder="Enter mobile number" /></div></div></div>
                {response === 'accepted' && <div>
                  <SectionTitle number="02" title="Room Guest Details" />
                  <div className="mt-5 space-y-5">
                    {rooms.map((room, ri) => (
                      <RoomCard key={ri} index={ri} room={room} rates={rates} inputClass={inputClass} labelClass={labelClass}
                        firstOccupantName={ri === 0 ? form.participantName : null}
                        canRemoveRoom={rooms.length > 1 && ri > 0}
                        onRemoveRoom={() => removeRoom(ri)}
                        onRoomField={(field, value) => setRoomField(ri, field, value)}
                        onOccupantChange={(oi, field, value) => updateOccupant(ri, oi, field, value)}
                        onAddOccupant={() => addOccupant(ri)}
                        onRemoveOccupant={oi => removeOccupant(ri, oi)} />
                    ))}
                  </div>
                </div>}
                <div><SectionTitle number="03" title="Additional Information" /><div className="mt-5"><label className={labelClass}>Special Requirements / Notes</label><textarea className={inputClass} rows={3} value={form.specialRequirements} onChange={e => setField('specialRequirements', e.target.value)} placeholder="Any special requirements?" /></div></div>
                {response === 'accepted' && <div><SectionTitle number="04" title="Booking Summary" /><div className="mt-5 rounded-2xl bg-[#f1f6ef] p-5 sm:p-7">
                  {rooms.map((room, index) => <SummaryRow key={index} label={`Room ${index + 1} (${SHARING_TYPES[room.sharingType]?.label || 'Select sharing type'})`} value={money(roomCost(room, rates))} />)}
                  <div className="my-4 border-t border-emerald-900/15" /><div className="flex items-center justify-between text-lg font-bold"><span>Total Amount</span><span className="text-2xl">{money(totalAmount)}</span></div>
                  <p className="mt-3 text-xs text-slate-500">All package prices include applicable taxes. Children below 6 years are complimentary.</p>
                </div></div>}
              </section>
              <button disabled={busy || paymentInProgress} className="w-full rounded-xl bg-[#24513a] px-5 py-4 font-bold text-white transition hover:bg-[#193d2a] disabled:opacity-60">{busy ? 'Preparing secure payment…' : paymentInProgress ? 'Complete payment in Razorpay…' : response === 'accepted' ? `Pay ${money(totalAmount)} & Submit Registration →` : 'Submit Decline →'}</button>
            </form>}

            {step === 'complete' && <div className="py-8 text-center"><div className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-full bg-emerald-100 text-emerald-700"><span className="material-symbols-outlined text-4xl">check</span></div><h3 className="text-2xl font-bold">Thank you, {displayName}!</h3><p className="mt-3 text-slate-600">Your Elixir Woods tour registration has been submitted.</p></div>}
          </div>
        </section>
        <p className="mt-5 text-center text-xs text-slate-500">IT Leaders Community · Member Tour Registration</p>
      </div>

      <ForgotPinModal isOpen={forgotOpen} onClose={() => setForgotOpen(false)} initialPhone={phone || member?.phone_number || ''} onSuccess={async ({ newPin }) => {
        const updatedMember = { ...member, login_pin: newPin }
        setMember(updatedMember)
        setPin(newPin)
        setForgotOpen(false)
        setError('')
        try { await loadMemberRegistration(updatedMember) }
        catch (err) { setError(err.message || 'Could not load your tour registration.') }
      }} />

      {overflowPrompt && <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 px-4">
        <div role="alertdialog" aria-modal="true" className="w-full max-w-sm rounded-2xl bg-white p-6 shadow-2xl">
          <h3 className="text-lg font-bold text-slate-900">Too many adults in this room</h3>
          <p className="mt-2 text-sm text-slate-600">{overflowPrompt.message}</p>
          <div className="mt-6 flex gap-3">
            <button type="button" onClick={dismissOverflowPrompt} className="flex-1 rounded-xl border border-slate-200 px-4 py-2.5 text-sm font-semibold text-slate-600 hover:bg-slate-50">Dismiss</button>
            <button type="button" onClick={confirmOverflowPrompt} className="flex-1 rounded-xl bg-blue-800 px-4 py-2.5 text-sm font-semibold text-white hover:bg-blue-900">+ Add another room</button>
          </div>
        </div>
      </div>}
    </main>
  )
}

function SectionTitle({ number, title }) {
  return <h3 className="flex items-center gap-3 text-lg font-bold text-[#174b36]"><span className="flex h-10 w-10 items-center justify-center rounded-full bg-[#eaf2eb] text-base">{number}</span>{title}</h3>
}

function RoomCard({ index, room, rates, onRoomField, onOccupantChange, onAddOccupant, onRemoveOccupant, onRemoveRoom, canRemoveRoom, firstOccupantName, inputClass, labelClass }) {
  const validationError = roomValidationError(room)
  const cost = roomCost(room, rates)
  const occupants = room.occupants || []

  return (
    <div className="rounded-2xl border border-slate-200 bg-[#fbfcfa] p-5">
      <div className="mb-4 flex items-center justify-between">
        <h4 className="font-bold text-[#174b36]">Room {index + 1}</h4>
        {canRemoveRoom && <button type="button" onClick={onRemoveRoom} className="text-sm font-semibold text-red-600 hover:underline">Remove room</button>}
      </div>

      {index === 0 && <fieldset className="mb-4">
        <legend className={labelClass}>How are you joining? *</legend>
        <div className="space-y-3">
          <label className={`flex cursor-pointer items-start gap-3 rounded-xl border p-4 ${room.shareMode === 'family' ? 'border-emerald-800 bg-[#edf4ee]' : 'border-slate-200'}`}>
            <input type="radio" name={`shareMode-${index}`} checked={room.shareMode === 'family'} onChange={() => onRoomField('shareMode', 'family')} className="mt-1 accent-emerald-900" />
            <span><strong className="block">Joining with your family member(s)</strong><small className="text-slate-500">Max {MAX_FAMILY_OCCUPANTS} persons in a room including children</small></span>
          </label>
          <label className={`flex cursor-pointer items-start gap-3 rounded-xl border p-4 ${room.shareMode === 'members' ? 'border-emerald-800 bg-[#edf4ee]' : 'border-slate-200'}`}>
            <input type="radio" name={`shareMode-${index}`} checked={room.shareMode === 'members'} onChange={() => onRoomField('shareMode', 'members')} className="mt-1 accent-emerald-900" />
            <span><strong className="block">Joining as Single or sharing with other ITLC Member(s)</strong><small className="text-slate-500">Max 4 adults in a room</small></span>
          </label>
        </div>
      </fieldset>}

      <fieldset className="mb-4">
        <legend className={labelClass}>Select Sharing Type *</legend>
        <div className="space-y-3">
          {Object.entries(SHARING_TYPES).filter(([key]) => room.shareMode !== 'family' || key !== 'single').map(([key, type]) => (
            <label key={key} className={`flex cursor-pointer items-center justify-between rounded-xl border p-4 ${room.sharingType === key ? 'border-emerald-800 bg-[#edf4ee]' : 'border-slate-200'}`}>
              <span className="flex items-center gap-3">
                <input type="radio" name={`sharingType-${index}`} value={key} checked={room.sharingType === key}
                  onChange={() => onRoomField('sharingType', key)} className="accent-emerald-900" />
                <span><strong className="block">{type.label}</strong><small>Max {type.maxAdults} adult(s), per person including tax</small></span>
              </span>
              <strong>{money(rates[key])}</strong>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="mb-4 space-y-4">
        <label className={labelClass}>{room.shareMode === 'family' ? 'Family Members' : 'Occupants'} *</label>
        {occupants.map((occupant, oi) => {
          const isLockedSelf = oi === 0 && !!firstOccupantName
          return (
          <div key={oi} className="rounded-xl border border-slate-200 bg-white p-4">
            <div className="flex items-center justify-between">
              <span className="text-sm font-semibold text-slate-500">{isLockedSelf ? 'Occupant 1 (You)' : `Occupant ${oi + 1}`}</span>
              {oi > 0 && <button type="button" onClick={() => onRemoveOccupant(oi)} className="text-sm font-semibold text-red-600 hover:underline">Remove</button>}
            </div>
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-500">Name</label>
                {isLockedSelf
                  ? <input className={`${inputClass} bg-slate-100`} value={firstOccupantName} disabled />
                  : <input className={inputClass} value={occupant.name} onChange={e => onOccupantChange(oi, 'name', e.target.value)} placeholder="Full name" />}
              </div>
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-500">Type</label>
                {isLockedSelf
                  ? <input className={`${inputClass} bg-slate-100`} value="Adult" disabled />
                  : <select className={inputClass} value={occupant.type} onChange={e => onOccupantChange(oi, 'type', e.target.value)}>
                      {Object.entries(OCCUPANT_TYPES).filter(([key]) => room.shareMode === 'family' || key === 'adult').map(([key, t]) => {
                        const rate = key === 'child_with_bed' ? rates.childWithBed : key === 'child_without_bed' ? rates.childWithoutBed : key === 'child_below6' ? 0 : null
                        return <option key={key} value={key}>{t.label}{rate !== null ? ` – ${money(rate)}` : ''}</option>
                      })}
                    </select>}
              </div>
              {room.shareMode === 'members' && !isLockedSelf && oi > 0 && <div className="sm:col-span-2">
                <label className="mb-1 block text-xs font-semibold text-slate-500">Registered ITLC Mobile Number</label>
                <input className={inputClass} type="tel" value={occupant.mobileNumber} onChange={e => onOccupantChange(oi, 'mobileNumber', e.target.value)} placeholder="Enter their ITLC registered number" />
              </div>}
            </div>
          </div>
        )})}
        {room.shareMode === 'family' && <button type="button" onClick={onAddOccupant} className="w-full rounded-xl border border-dashed border-emerald-700 py-3 text-sm font-semibold text-emerald-800 hover:bg-emerald-50">+ Add family member</button>}
        {room.shareMode === 'members' && occupants.length < (SHARING_TYPES[room.sharingType]?.maxAdults || MAX_PER_ROOM_COUNT) && <button type="button" onClick={onAddOccupant} className="w-full rounded-xl border border-dashed border-emerald-700 py-3 text-sm font-semibold text-emerald-800 hover:bg-emerald-50">+ Add a known ITLC member to share with (optional)</button>}
      </div>

      {validationError && <p role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{validationError}</p>}

      <div className="rounded-xl bg-white p-4 text-right">
        <span className="text-sm text-slate-500">Room Cost: </span>
        <strong className="text-lg">{money(cost)}</strong>
      </div>
    </div>
  )
}

function SummaryRow({ label, value }) {
  return <div className="mb-3 flex items-center justify-between text-sm"><span>{label}</span><span className="font-medium">{value}</span></div>
}
