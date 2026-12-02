/**
 * Tiny bridge between the page and the lazily loaded 3D scene: the hero
 * fires this event each time it shows a new service, and the orb answers
 * with a "speaking" ripple. Lives in its own module so importing it does
 * not pull three.js into the main bundle.
 */
export const ORB_SPEAK_EVENT = 'orb:speak';

export function signalOrbSpeak() {
  window.dispatchEvent(new Event(ORB_SPEAK_EVENT));
}
