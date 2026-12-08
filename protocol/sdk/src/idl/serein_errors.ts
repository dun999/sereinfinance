
export const SereinErrorCode = {
  Math: 6000,
  Parameter: 6001,
  Unauthorized: 6002,
  Amount: 6003,
  Paused: 6004,
  Liquidity: 6005,
  Policy: 6006,
  Budget: 6007,
  Stale: 6008,
  Locked: 6009,
  Healthy: 6010,
  NothingToSweep: 6011,
  Oracle: 6012,
  Margin: 6013,
  Tick: 6014,
  MinNotional: 6015,
  BookFull: 6016,
  WouldCross: 6017,
  ReduceOnly: 6018,
  OpenInterest: 6019,
  NoOrder: 6020,
  NotTriggered: 6021,
  TriggerImmediate: 6022,
  TriggerFull: 6023,
  Maker: 6024,
  TooManyOrders: 6025,
  Invariant: 6026
};

export type SereinErrorName = keyof typeof SereinErrorCode;
