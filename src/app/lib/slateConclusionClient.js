'use client'
import { getSupabaseClient } from './supabaseClient.js'

export async function requestSlateConclusion(path, body) {
  const { data } = await getSupabaseClient().auth.getSession()
  const token = data?.session?.access_token
  if (!token) throw new Error('Sign in to save the facilitator decision.')
  const response = await fetch('/api/slate-liftoff' + path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + token },
    body: JSON.stringify(body),
    cache: 'no-store',
  })
  const result = await response.json().catch(() => null)
  if (!response.ok || !result?.ok) throw new Error(result?.error || 'The Slate decision could not be saved.')
  return result
}
