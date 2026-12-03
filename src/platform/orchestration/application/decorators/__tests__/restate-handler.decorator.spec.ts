import { Reflector } from '@nestjs/core';

import {
  RESTATE_HANDLER_METADATA,
  RestateHandler,
} from '../restate-handler.decorator';

describe('RestateHandler', () => {
  const reflector = new Reflector();

  it('should mark a decorated class as a Restate handler', () => {
    @RestateHandler()
    class TestHandler {}

    expect(reflector.get<boolean>(RESTATE_HANDLER_METADATA, TestHandler)).toBe(
      true,
    );
  });

  it('should not mark an undecorated class', () => {
    class TestHandler {}

    expect(
      reflector.get<boolean>(RESTATE_HANDLER_METADATA, TestHandler),
    ).toBeUndefined();
  });

  it('should not instantiate the decorated provider', () => {
    const constructorSpy = jest.fn();

    @RestateHandler()
    class TestHandler {
      constructor() {
        constructorSpy();
      }
    }

    expect(reflector.get<boolean>(RESTATE_HANDLER_METADATA, TestHandler)).toBe(
      true,
    );

    expect(constructorSpy).not.toHaveBeenCalled();
  });
});
