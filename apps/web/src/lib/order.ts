/**
 * Ordernummer i butiken, t.ex. SF-261130-0001. Mellanslag och små bokstäver går bra ("sf 261130 0001").
 * Servern gör samma sak (normalizeOrderNumber i api/src/routes/customerService.ts).
 */
export const ORDER_PATTERN = '^\\s*[Ss][Ff][\\s-]?\\d{6}[\\s-]?\\d{4}(-[0-9A-Fa-f]{4})?\\s*$';
export const ORDER_EXAMPLE = 'SF-261130-0001';
