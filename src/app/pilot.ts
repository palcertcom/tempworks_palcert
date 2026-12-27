// Local pilot mode (TempWorks Software2 local pilot). Set only by the pilot
// launcher at build time (VITE_PILOT_MODE=1). Absent in every normal build,
// where nothing below changes behaviour.
export const PILOT_MODE = import.meta.env.VITE_PILOT_MODE === '1';
