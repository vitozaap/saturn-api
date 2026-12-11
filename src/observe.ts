import { createObserveModule } from "@nestjs/observe"

// NestJS Observe (https://observe.nestjs.com): the module goes first in
// AppModule's imports, the instrument into NestFactory.create (main.ts).
export const { ObserveModule, ObserveInstrument } = createObserveModule()
