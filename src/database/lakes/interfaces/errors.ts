// what the pg driver and Node's network layer put on their errors
export interface DriverError {
  message: string;
  code?: string;
  severity?: string;
  detail?: string;
  hint?: string;
  table?: string;
  column?: string;
  constraint?: string;
  address?: string;
  port?: number;
  hostname?: string;
}
