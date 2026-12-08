import { useState } from 'react'
import { supabase } from '../lib/supabase'
import ForgotPinModal from '../components/ForgotPinModal'

const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:5000/api'
const SHARING_TYPES = {
  single: { label: 'Single Occupancy', maxAdults: 1, rate: 5500 },
  double: { label: 'Double Sharing', maxAdults: 2, rate: 3750 },
  triple: { label: 'Triple Sharing', maxAdults: 3, rate: 3000 },
  four: { label: 'Four Sharing', maxAdults: 4, rate: 2900 }
}
const CHILD_RATE_WITH_BED = 2200 // aged 6-12
const CHILD_RATE_WITHOUT_BED = 1800
const MAX_ROOM_COUNT = 20
const MAX_PER_ROOM_COUNT = 20
const blankRoom = () => ({ adultCount: '', sharingType: '', hasChildren: false, childrenWithBed: 0, childrenWithoutBed: 0, childrenBelowFive: 0 })
const blankForm = { participantName: '', participantPhone: '', specialRequirements: '' }
const money = amount => `₹${Number(amount).toLocaleString('en-IN')}`

function roomValidationError(room) {
  const adults = Number(room.adultCount)
  if (room.adultCount === '' || !Number.isInteger(adults) || adults < 1) return 'Enter the number of adults (at least 1).'
  if (!room.sharingType) return 'Select a sharing type.'
  const sharing = SHARING_TYPES[room.sharingType]
  if (adults > sharing.maxAdults) return `${sharing.label} allows a maximum of ${sharing.maxAdults} adult(s). Reduce the adult count or choose a different sharing type.`
  for (const [field, label] of [['childrenWithBed', 'Children aged 6-12'], ['childrenWithoutBed', 'Children without bed'], ['childrenBelowFive', 'Children below 5 years']]) {
    const n = Number(room[field])
    if (!Number.isInteger(n) || n < 0 || n > MAX_PER_ROOM_COUNT) return `${label} must be a whole number between 0 and ${MAX_PER_ROOM_COUNT}.`
  }
  return ''
}

function safeParseRooms(raw) {
  try { return JSON.parse(raw) } catch { return null }
}

function normalizeRoom(room) {
  return { ...room, adultCount: Number(room.adultCount) || 0, childrenWithBed: Number(room.childrenWithBed) || 0, childrenWithoutBed: Number(room.childrenWithoutBed) || 0, childrenBelowFive: Number(room.childrenBelowFive) || 0 }
}

function roomCost(room) {
  const sharing = SHARING_TYPES[room.sharingType]
  if (!sharing || roomValidationError(room)) return 0
  const adults = Number(room.adultCount) * sharing.rate
  const withBed = Number(room.childrenWithBed || 0) * CHILD_RATE_WITH_BED
  const withoutBed = Number(room.childrenWithoutBed || 0) * CHILD_RATE_WITHOUT_BED
  return adults + withBed + withoutBed
}

export default function TourRegistration() {
  const [step, setStep] = useState('phone')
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
    const legacyRoom = (!savedRooms || !savedRooms.length) && data && data.adult_count != null ? {
          adultCount: data.adult_count,
          sharingType: data.room_sharing_basis === '3' ? 'triple' : (data.room_sharing_basis === '2' ? 'double' : ''),
          childrenWithBed: data.children_with_bed ?? 0,
          childrenWithoutBed: data.children_without_bed ?? 0,
          childrenBelowFive: data.children_below_six ?? 0
        } : null
        const firstSaved = (savedRooms && savedRooms[0]) || legacyRoom
        if (firstSaved) {
      const childrenWithBed = firstSaved.childrenWithBed ?? 0
      const childrenWithoutBed = firstSaved.childrenWithoutBed ?? 0
      const childrenBelowFive = firstSaved.childrenBelowFive ?? 0
      setRooms([{
        adultCount: firstSaved.adultCount ?? '',
        sharingType: firstSaved.sharingType || '',
        hasChildren: Number(childrenWithBed) + Number(childrenWithoutBed) + Number(childrenBelowFive) > 0,
        childrenWithBed, childrenWithoutBed, childrenBelowFive
      }])
    } else {
      setRooms([blankRoom()])
    }
    setForm({
      participantName: data?.participant_name || foundMember.full_name || '',
      participantPhone: data?.participant_phone || foundMember.phone_number || '',
      specialRequirements: data?.special_requirements || ''
    })
    setResponse(data?.response === 'declined' ? 'declined' : 'accepted')
    setStep('form')
  }

  function updateRoom(index, field, value) {
    setRooms(current => current.map((r, i) => (i === index ? { ...r, [field]: value } : r)))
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
      const normalizedRooms = rooms.map(normalizeRoom)
      for (let i = 0; i < normalizedRooms.length; i++) {
        const roomError = roomValidationError(normalizedRooms[i])
        if (roomError) throw new Error(`Room ${i + 1}: ${roomError}`)
      }
      if (totalAmount <= 0) throw new Error('The payment amount must be greater than zero.')
      if (!await loadRazorpay()) throw new Error('Unable to load Razorpay. Check your internet connection and try again.')
      setBusy(false)
      setPaymentInProgress(true)
      const payment = await new Promise((resolve, reject) => {
        const checkout = new window.Razorpay({
          key: import.meta.env.VITE_RAZORPAY_KEY_ID || '',
          amount: Math.round(totalAmount * 100), currency: 'INR',
          name: 'IT Leaders Community', description: 'Elixir Woods Tour Registration',
          prefill: { name: form.participantName, contact: form.participantPhone, email: member.email || '' },
          theme: { color: '#24513a' }, handler: resolve,
          modal: { ondismiss: () => reject(new Error('Payment cancelled. No registration details were saved.')) }
        })
        checkout.on('payment.failed', event => reject(new Error(event.error?.description || 'Payment failed. No registration details were saved.')))
        checkout.open()
      })
      if (!payment?.razorpay_payment_id) throw new Error('Razorpay did not return a payment ID. Your registration was not saved.')
      await persistRegistration(payment, normalizedRooms)
    } catch (err) {
      setError(err.message || 'Unable to save your response.')
    } finally { setBusy(false); setPaymentInProgress(false) }
  }

  async function persistRegistration(payment, roomsForSave = rooms) {
    const result = await fetch(`${API_URL}/tour-registrations`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ memberId: member.id, response, ...form, rooms: roomsForSave.map(normalizeRoom), paymentId: payment?.razorpay_payment_id || null, paymentStatus: payment ? 'paid' : 'not_required' })
    })
    const data = await result.json()
    if (!result.ok) throw new Error(data.error || 'Unable to save your response.')
    setSaved(data)
    setStep('complete')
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
  const totalAmount = response === 'accepted' ? rooms.reduce((sum, r) => sum + roomCost(r), 0) : 0
  const setField = (name, value) => setForm(current => ({ ...current, [name]: value }))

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

            {step === 'phone' && <form onSubmit={verifyPhone} className="space-y-5">
              <div><label className={labelClass}>Registered mobile number</label><input className={inputClass} type="tel" autoComplete="tel" value={phone} onChange={e => setPhone(e.target.value)} placeholder="Enter your ITLC registered number" required /></div>
              <button disabled={busy} className="w-full rounded-xl bg-blue-800 px-5 py-3.5 font-semibold text-white transition hover:bg-blue-900 disabled:opacity-60">{busy ? 'Checking member…' : 'Continue'}</button>
              <p className="text-center text-sm text-slate-500">Only registered ITLC members can submit a tour response.</p>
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
                  <div className="mt-5">
                    <RoomCard index={0} room={rooms[0]} inputClass={inputClass} labelClass={labelClass}
                      onChange={(field, value) => updateRoom(0, field, value)} canRemove={false} />
                  </div>
                </div>}
                <div><SectionTitle number="03" title="Additional Information" /><div className="mt-5"><label className={labelClass}>Special Requirements / Notes</label><textarea className={inputClass} rows={3} value={form.specialRequirements} onChange={e => setField('specialRequirements', e.target.value)} placeholder="Any special requirements?" /></div></div>
                {response === 'accepted' && <div><SectionTitle number="04" title="Booking Summary" /><div className="mt-5 rounded-2xl bg-[#f1f6ef] p-5 sm:p-7">
                  {rooms.map((room, index) => <SummaryRow key={index} label={`Room ${index + 1} (${SHARING_TYPES[room.sharingType]?.label || 'Select sharing type'})`} value={money(roomCost(room))} />)}
                  <div className="my-4 border-t border-emerald-900/15" /><div className="flex items-center justify-between text-lg font-bold"><span>Total Amount</span><span className="text-2xl">{money(totalAmount)}</span></div>
                  <p className="mt-3 text-xs text-slate-500">All package prices include applicable taxes. Children below 5 years are complimentary.</p>
                </div></div>}
              </section>
              <button disabled={busy || paymentInProgress} className="w-full rounded-xl bg-[#24513a] px-5 py-4 font-bold text-white transition hover:bg-[#193d2a] disabled:opacity-60">{busy ? 'Preparing secure payment…' : paymentInProgress ? 'Complete payment in Razorpay…' : response === 'accepted' ? `Pay ${money(totalAmount)} & Submit Registration →` : 'Submit Decline →'}</button>
            </form>}

            {step === 'complete' && <div className="py-8 text-center"><div className="mx-auto mb-5 flex h-16 w-16 items-center justify-center rounded-full bg-emerald-100 text-emerald-700"><span className="material-symbols-outlined text-4xl">check</span></div><h3 className="text-2xl font-bold">Thank you, {member.full_name}!</h3><p className="mt-3 text-slate-600">Your Elixir Woods tour registration has been submitted.</p></div>}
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
    </main>
  )
}

function SectionTitle({ number, title }) {
  return <h3 className="flex items-center gap-3 text-lg font-bold text-[#174b36]"><span className="flex h-10 w-10 items-center justify-center rounded-full bg-[#eaf2eb] text-base">{number}</span>{title}</h3>
}

function PriceCount({ label, price, value, onChange, inputClass }) {
  return <div><div className="mb-2 flex items-center justify-between text-sm font-semibold"><span>{label}</span><span className="text-emerald-800">{price}</span></div><input className={inputClass} type="number" min="0" max={MAX_PER_ROOM_COUNT} value={value} onChange={e => onChange(e.target.value)} /></div>
}

function RoomCard({ index, room, onChange, onRemove, canRemove, inputClass, labelClass }) {
  const validationError = roomValidationError(room)
  const cost = roomCost(room)
  return (
    <div className="rounded-2xl border border-slate-200 bg-[#fbfcfa] p-5">
      <div className="mb-4 flex items-center justify-between">
        <h4 className="font-bold text-[#174b36]">Room {index + 1}</h4>
        {canRemove && <button type="button" onClick={onRemove} className="text-sm font-semibold text-red-600 hover:underline">Remove</button>}
      </div>

      <div className="mb-4">
        <label className={labelClass}>Number of Adults *</label>
        <input className={inputClass} type="number" min="1" max={MAX_PER_ROOM_COUNT} value={room.adultCount}
          onChange={e => onChange('adultCount', e.target.value)} required />
      </div>

      <fieldset className="mb-4">
        <legend className={labelClass}>Select Sharing Type *</legend>
        <div className="space-y-3">
          {Object.entries(SHARING_TYPES).map(([key, type]) => (
            <label key={key} className={`flex cursor-pointer items-center justify-between rounded-xl border p-4 ${room.sharingType === key ? 'border-emerald-800 bg-[#edf4ee]' : 'border-slate-200'}`}>
              <span className="flex items-center gap-3">
                <input type="radio" name={`sharingType-${index}`} value={key} checked={room.sharingType === key}
                  onChange={() => onChange('sharingType', key)} className="accent-emerald-900" />
                <span><strong className="block">{type.label}</strong><small>Max {type.maxAdults} adult(s), per person including tax</small></span>
              </span>
              <strong>{money(type.rate)}</strong>
            </label>
          ))}
        </div>
      </fieldset>

      {validationError && <p role="alert" className="mb-4 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-sm text-red-700">{validationError}</p>}

      <div className="mb-4">
        <label className="flex items-center gap-3 rounded-xl border border-slate-200 bg-[#f5f8f4] p-4">
          <input type="checkbox" checked={room.hasChildren} onChange={e => {
            const checked = e.target.checked
            onChange('hasChildren', checked)
            if (!checked) {
              onChange('childrenWithBed', 0)
              onChange('childrenWithoutBed', 0)
              onChange('childrenBelowFive', 0)
            }
          }} className="h-5 w-5 accent-emerald-900" />
          <span className="font-semibold">Accompanying children in this room?</span>
        </label>
        {room.hasChildren && <div className="mt-4 space-y-5 rounded-2xl border border-slate-200 bg-white p-5">
          <PriceCount label="Children aged 6-12 years" price="₹2,200" value={room.childrenWithBed} onChange={v => onChange('childrenWithBed', v)} inputClass={inputClass} />
          <PriceCount label="Children without bed" price="₹1,800" value={room.childrenWithoutBed} onChange={v => onChange('childrenWithoutBed', v)} inputClass={inputClass} />
          <PriceCount label="Children below 5 years" price="FREE" value={room.childrenBelowFive} onChange={v => onChange('childrenBelowFive', v)} inputClass={inputClass} />
        </div>}
      </div>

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
