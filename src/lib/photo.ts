import { shallowReactive } from 'vue'

/** Mi foto, la que ven los demás. Vacía: mis iniciales. La guarda la app; en el navegador no hay. */
export const mine = shallowReactive({ photo: '' })

/** Lo que manda otra persona solo se pinta si es una imagen pequeña que viene entera. */
export const isPhoto = (it: unknown): it is string => typeof it === 'string' && it.length < 66_000 && /^data:image\/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$/.test(it)
