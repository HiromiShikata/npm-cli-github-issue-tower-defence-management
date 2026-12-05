const CYRB53_H1_MULTIPLIER = 2654435761;
const CYRB53_H2_MULTIPLIER = 1597334677;
const CYRB53_FINAL_H1_MULTIPLIER = 2246822507;
const CYRB53_FINAL_H2_MULTIPLIER = 3266489909;

export const computeBodyDigest = (body: string): string => {
  let firstHash = 0xdeadbeef;
  let secondHash = 0x41c6ce57;

  for (let index = 0; index < body.length; index += 1) {
    const codeUnit = body.charCodeAt(index);
    firstHash = Math.imul(firstHash ^ codeUnit, CYRB53_H1_MULTIPLIER);
    secondHash = Math.imul(secondHash ^ codeUnit, CYRB53_H2_MULTIPLIER);
  }

  firstHash =
    Math.imul(firstHash ^ (firstHash >>> 16), CYRB53_FINAL_H1_MULTIPLIER) ^
    Math.imul(secondHash ^ (secondHash >>> 13), CYRB53_FINAL_H2_MULTIPLIER);
  secondHash =
    Math.imul(secondHash ^ (secondHash >>> 16), CYRB53_FINAL_H1_MULTIPLIER) ^
    Math.imul(firstHash ^ (firstHash >>> 13), CYRB53_FINAL_H2_MULTIPLIER);

  return (4294967296 * (2097151 & secondHash) + (firstHash >>> 0)).toString(16);
};
