import type { CreateRoom, GetRoomGifts, GetUser } from '../api.ts';
import { getRoomGiftsWithDeps, getUserWithDeps } from './http.ts';
import { createRoomWithDeps } from './room.ts';

export const createRoom: CreateRoom = (events) => createRoomWithDeps(events);
export const getRoomGifts: GetRoomGifts = (room) => getRoomGiftsWithDeps(room);
export const getUser: GetUser = (cookie) => getUserWithDeps(cookie);
