import { combineReducers } from '@reduxjs/toolkit';
import clientsReducer from './clients/clients-slice';

const clientsPortalReducer = combineReducers({
  clientsReducer: clientsReducer,
});

export default clientsPortalReducer;
