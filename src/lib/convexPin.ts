import { useCallback } from 'react'
import { useConvex, useMutation, useQuery } from 'convex/react'
import type { FunctionArgs, FunctionReference, FunctionReturnType } from 'convex/server'
import { usePin } from './pin'

type SinPin<A> = Omit<A, 'pin' | 'actor'>

/**
 * useQuery que inyecta `pin` automáticamente. Si no hay PIN guardado o args === 'skip',
 * la query no se ejecuta (retorna undefined).
 */
export function usePinQuery<Q extends FunctionReference<'query'>>(
  ref: Q,
  args?: SinPin<FunctionArgs<Q>> | 'skip',
): FunctionReturnType<Q> | undefined {
  const { pin } = usePin()
  const finalArgs = pin === null || args === 'skip' ? 'skip' : { ...(args ?? {}), pin }
  // El cast es necesario porque Omit<> pierde la relación con FunctionArgs<Q>.
  return useQuery(ref, finalArgs as FunctionArgs<Q> | 'skip')
}

/**
 * useMutation que inyecta `pin` y `actor` (el perfil del dispositivo, queda como
 * registradoPor) automáticamente en cada llamada.
 */
export function usePinMutation<M extends FunctionReference<'mutation'>>(
  ref: M,
): (args?: SinPin<FunctionArgs<M>>) => Promise<FunctionReturnType<M>> {
  const { pin, perfil } = usePin()
  const mutate = useMutation(ref)
  return useCallback(
    (args?: SinPin<FunctionArgs<M>>) =>
      mutate({ ...(args ?? {}), pin: pin ?? '', ...(perfil ? { actor: perfil } : {}) } as FunctionArgs<M>),
    [mutate, pin, perfil],
  )
}

/** Consulta puntual (no reactiva) con `pin`, p. ej. para armar un diálogo de confirmación. */
export function usePinQueryFn<Q extends FunctionReference<'query'>>(
  ref: Q,
): (args?: SinPin<FunctionArgs<Q>>) => Promise<FunctionReturnType<Q>> {
  const { pin } = usePin()
  const convex = useConvex()
  return useCallback(
    (args?: SinPin<FunctionArgs<Q>>) => convex.query(ref, { ...(args ?? {}), pin: pin ?? '' } as FunctionArgs<Q>),
    [convex, ref, pin],
  )
}
