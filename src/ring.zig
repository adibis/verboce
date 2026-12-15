// SPDX-License-Identifier: MIT

//! A fixed ring, the shape of every hardware queue in this model.

pub fn Ring(comptime T: type, comptime slots: u32) type {
    return struct {
        const Self = @This();

        items: [slots]T = undefined,
        head: u32 = 0,
        count: u32 = 0,

        pub fn push(self: *Self, item: T) bool {
            if (self.count == slots) return false;
            self.items[(self.head + self.count) % slots] = item;
            self.count += 1;
            return true;
        }

        pub fn pop(self: *Self) ?T {
            if (self.count == 0) return null;
            const item = self.items[self.head];
            self.head = (self.head + 1) % slots;
            self.count -= 1;
            return item;
        }

        /// The nth oldest item, or null past the end.
        pub fn at(self: *Self, n: u32) ?*T {
            if (n >= self.count) return null;
            return &self.items[(self.head + n) % slots];
        }

        pub fn last(self: *Self) ?*T {
            return if (self.count == 0) null else self.at(self.count - 1);
        }

        pub fn clear(self: *Self) void {
            self.head = 0;
            self.count = 0;
        }
    };
}
