// Shared inputs for the fixture writers. The page has independent numeric targets.
export const palette = ['183047', '0099ac', '76deca', 'ffede0', 'fc8a32', 'd94458', '6241a3', '386ee6'];
export const colours = palette.map(c => [...Buffer.from(c, 'hex')]);
export const opacity = [255, 255, 255, 255, 0, 64, 128, 192];
const hdr = [25, 80, 203, 400, 650, 1000];
export const steps = [...hdr.map(n => Math.min(n,203)), ...hdr];
export const linear = v => v <= .04045 ? v/12.92 : ((v+.055)/1.055)**2.4;
