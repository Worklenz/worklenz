import { createContext, useContext } from 'react';

/**
 * True for Owners and Admins, false for a client's account owner. The account owner works with their
 * own clients, without quotes, invoices, portal settings or client administration.
 *
 * This only decides what is shown; the server checks every request. ClientPortalStaffGuard provides it.
 */
export const PortalAdminContext = createContext(true);

export const useIsPortalAdmin = (): boolean => useContext(PortalAdminContext);
