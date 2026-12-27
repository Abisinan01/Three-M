/**
 * Rupee amounts (balances, order totals, transactions) are exact to the paisa: every result is
 * rounded through whole paise, so float errors such as 0.1 + 0.2 = 0.30000000000000004 never add up.
 *
 * Prices, NAVs and average prices are rates, not amounts. They keep all their decimals.
 */
export const roundToPaise = (rupees: number): number => {
    // toPrecision removes float noise first: 1.005 * 100 is 100.49999999999999, not 100.5.
    const paise = Math.round(Number((Math.abs(rupees) * 100).toPrecision(15)));
    return paise === 0 ? 0 : (Math.sign(rupees) * paise) / 100;
};

/** Mutual fund units are held to 4 decimals. */
export const roundUnits = (units: number): number => Number(units.toFixed(4));
