// Stands in for Node-only modules in the browser bundle. Some PGlite
// extension packages import `fs/promises` behind a Node check, and the
// browser never reaches that code.
export default {};
