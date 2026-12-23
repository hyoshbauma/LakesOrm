import 'reflect-metadata'
import { LakesError } from './src/database/lakes/tools/lakes-error';
import { lakesLogger } from './src/database/lakes/tools/lakes-logger';

// Decorator factory with configuration options transient
export function Injectable() {
  return function (target: Function) {
    Reflect.defineMetadata('injectable', true, target);
  };
}

// Decorator factory with configuration options 
export function Singleton<T extends { new (...args: any[]): {} }>(constructor: T) {
  let instance: T | null = null;

  // Return a new class that wraps the original
  const Wrapped = class extends constructor {
    constructor(...args: any[]) {
      // Return existing instance if available
      if (instance) {
        return instance;
      }
      super(...args);
      instance = this as unknown as T;
    }
  };

  // keep the original name: the container registers classes by name
  Object.defineProperty(Wrapped, 'name', { value: constructor.name });

  return Wrapped;
}


/** A class the container can build: its constructor parameters are resolved from design:paramtypes. */
// any[] is what TypeScript requires for a constructor that any class can satisfy
type Constructor<T = object> = new (...args: any[]) => T;

// constructor parameter types with no class to build: interfaces and unions come out as Object
const NOT_INJECTABLE = new Set<unknown>([Object, String, Number, Boolean, Symbol, BigInt, Array, Function, Promise]);

export class Container {

  // instances by class name (@Singleton keeps the original name for this reason)
  protected dependencies = new Map<string, object>();

  register(deps: Constructor[]) {
    for (const target of deps) {
      this.resolve(target);
    }

    return this;
  }

  // builds a class once, after building the classes its constructor needs
  private resolve(target: Constructor): object | undefined {
    const existing = this.dependencies.get(target.name);
    if (existing) return existing;

    if (!Reflect.getMetadata('injectable', target)) return undefined;

    // the types of the constructor's parameters
    const paramTypes: Constructor[] = Reflect.getMetadata('design:paramtypes', target) ?? [];

    const children = paramTypes.map((paramType, index) => {
      // a parameter typed with an interface, a union or a primitive has no class to build: an empty
      // object would be injected without a word
      if (paramType === undefined || NOT_INJECTABLE.has(paramType)) {
        throw new LakesError(`${target.name}: constructor parameter ${index + 1} has no class the container can build (an interface or a primitive type?); type it with an @Injectable() class`);
      }
      return this.resolve(paramType) ?? this.instantiate(paramType);
    });

    return this.instantiate(target, children);
  }

  private instantiate(target: Constructor, args: unknown[] = []): object {
    const instance = new target(...args);
    this.dependencies.set(target.name, instance);
    return instance;
  }

  public get<T extends Constructor>(serviceClass: T): InstanceType<T> {
    const instance = this.dependencies.get(serviceClass.name);
    if (!instance) {
      throw new LakesError(`${serviceClass.name} is not registered in the container: add it to register([...]) and mark it @Injectable()`);
    }
    return instance as InstanceType<T>;
  }

  getInstanceOf<T extends Constructor>(serviceClass: T): InstanceType<T> {
    return this.get(serviceClass);
  }

  showDependencies(): void
  {
    lakesLogger().info(`Registered: ${[...this.dependencies.keys()].join(', ')}`);
  }
}
