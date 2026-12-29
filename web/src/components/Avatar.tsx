import { useLayoutEffect, useRef, type CSSProperties } from "react";
import clsx from "clsx";
import { WandSparklesIcon } from "../icons";
import type { BotRole } from "../lib/botRoles";
import { AvatarPlayer, type GazeSource } from "./avatarPlayer";
import { roleName } from "../lib/kinbot/avatarWords";
import { ObjectAvatar } from "./ObjectAvatar";
import { isObjectShape, objectDefinition, safeDefinition } from "../lib/objectAvatars";
import { useApp } from "../store";
import { botColor, type AvatarState } from "../lib/character";
import type { AvatarMaterialName } from "../../../shared/avatar-material.mts";
import { FaceBadge, type FaceSurface } from "./kinbot/FaceBadge"; // Status badge
import { badgeDiameter, badgeForState, GLOW_MIN_SIZE, type FaceBadgeKind } from "../lib/kinbot/faceBadge";
import { usePicture } from "./TicketImg";
import { engineState, useFaceReady, useShake } from "../lib/kinbot/faceMotion"; // State motion

export { SHAPE_NAMES, COLORS, COLOR_NAMES, botColor } from "../lib/character";
export type { AppAvatarState, AvatarState } from "../lib/character";

export function useObjectDefinition(
  { shape = "sphere", picture, definition }: { shape?: string; picture?: string | null; definition?: unknown },
  enabled = true,
) {
  return useApp((s) =>
    enabled && !picture && isObjectShape(shape)
      ? (safeDefinition(definition) ??
        objectDefinition(shape, Object.values(s.bots)) ??
        objectDefinition(shape, Object.values(s.historicalBots)))
      : null,
  );
}

export function Avatar({
  shape = "sphere",
  color = "teal",
  material,
  size = 32,
  state = "idle",
  role,
  className,
  picture: address,
  definition,
  still = false,
  badge,
  badgeSurface,
  badgeSilent = false,
  badgeLabel,
  glow = true,
  gaze,
}: {
  shape?: string;
  color?: string;
  material?: AvatarMaterialName;
  size?: number;
  state?: AvatarState;
  role?: BotRole | null;
  className?: string;
  picture?: string | null;
  /** A look that isn't saved on a Bot yet, such as an import being previewed. */
  definition?: unknown;
  /** One held pose: no blink, no breathing, no eyes on the pointer. */
  still?: boolean;
  /** The status badge. `true` derives it from `state`; a kind or null says it. Left out, the face wears none. */
  badge?: boolean | FaceBadgeKind | null;
  /** What the page behind the face is, for the badge's ring. */
  badgeSurface?: FaceSurface;
  /** The text beside the face already says the status, so assistive tech does not hear the badge too. */
  badgeSilent?: boolean;
  /** What a "paused" badge says when it knows why (a budget limit, a stuck run); otherwise the kind's own label. */
  badgeLabel?: string;
  /** The halo and inner shading (faces of 24 px and up). */
  glow?: boolean;
  /** Where the face looks, instead of at the pointer. */
  gaze?: GazeSource;
}) {
  const photo = usePicture(address);
  const picture = photo.src; // null while it can't be shown: the face is drawn instead
  const object = useObjectDefinition({ shape, picture, definition });
  const svg = useRef<SVGSVGElement>(null);
  const player = useRef<AvatarPlayer | null>(null);
  // An object nobody can resolve, such as one a Bot wrote badly, falls back to the ball.
  const engineShape = isObjectShape(shape) ? "ball" : shape;
  const pose = engineState(state); // Waiting glances, failed sits sad
  const ready = useFaceReady(); // What the page shows before T3's snapshot is not a change
  const shaking = useShake(state, ready); // One shake as a face fails
  const props = { shape: engineShape, fill: botColor(color), size, state: pose, gaze, still };
  const wearing = badge === true ? badgeForState(state) : badge || null;
  const star = Math.max(12, size * 0.32); // The role mark's size, to lift it when a badge owns the corner
  const raised = !!wearing && badgeDiameter(size) > 0;
  const latest = useRef(props);
  latest.current = props;

  useLayoutEffect(() => {
    if (!svg.current || object) return;
    const p = new AvatarPlayer(svg.current, latest.current);
    player.current = p;
    return () => {
      p.destroy();
      player.current = null;
    };
  }, [picture, !object]);

  useLayoutEffect(() => {
    player.current?.update({ shape: engineShape, fill: botColor(color), size, state: pose, gaze, still });
  }, [engineShape, color, size, pose, picture, gaze, still]);

  return (
    <span
      className={clsx("kin-face relative inline-block shrink-0", className)}
      style={{ width: size, height: size, "--face-fill": botColor(color) } as CSSProperties}
      data-avatar-state={state}
      data-avatar-pose={pose}
      data-face-shake={shaking ? "" : undefined}
      data-lit={glow && size >= GLOW_MIN_SIZE ? "" : undefined}
    >
      {/* Halo and shading */}
      {picture ? (
        <img
          src={picture}
          onError={photo.onError}
          width={size}
          height={size}
          alt=""
          className="size-full rounded-full object-cover"
        />
      ) : object ? (
        <ObjectAvatar
          key={object.id}
          definition={object}
          color={color}
          size={size}
          state={state}
          material={material}
          still={still}
        />
      ) : (
        <svg ref={svg} width={size} height={size} className="overflow-visible" aria-hidden="true" />
      )}
      {role && (
        <span
          role="img"
          title={roleName(role)}
          aria-label={roleName(role)}
          className="kin-face-role absolute -right-0.5 -bottom-0.5 grid place-items-center rounded-full bg-[var(--pill)] text-[var(--pill-fg)] ring-2 ring-[var(--bg-sidebar)]" /* The star slides up while a status badge owns the bottom-right */
          data-raised={raised ? "" : undefined}
          style={{
            width: star,
            height: star,
            fontSize: Math.max(7, size * 0.2),
            transform: raised ? `translateY(${star - size - 4}px)` : undefined,
          }}
        >
          {/* i18n-ok: the role's id */}
          {role === "Main Bot" ? "★" : <WandSparklesIcon aria-hidden="true" size={Math.max(9, size * 0.2)} />}
        </span>
      )}
      {badge !== undefined && badge !== false && (
        <FaceBadge
          kind={wearing}
          size={size}
          surface={badgeSurface}
          ready={ready}
          silent={badgeSilent}
          label={badgeLabel}
        />
      )}
    </span>
  );
}

export function GroupAvatar({
  members,
  size = 32,
}: {
  members: { slug?: string; shape: string; color: string; avatarImage?: string | null }[];
  size?: number;
}) {
  const visible = members.slice(0, 3);
  const count = members.length - visible.length;
  // Two members read best side by side; three form a triangle; a bigger room keeps the triangle
  // and shows how many members are not drawn instead of pretending there are only three.
  const two = members.length === 2;
  const one = members.length === 1;
  const spot = two ? size * 0.62 : size * 0.56;
  const spots = two
    ? [
        { left: size * 0.02, top: size * 0.19 },
        { left: size * 0.36, top: size * 0.19 },
      ]
    : [
        { left: size * 0.22, top: 0 },
        { left: 0, top: size * 0.44 },
        { left: size * 0.44, top: size * 0.44 },
      ];
  return (
    <span className="relative inline-block shrink-0" style={{ width: size, height: size }} aria-hidden="true">
      {one ? (
        <span className="absolute" style={{ left: size * 0.1, top: size * 0.1 }}>
          <Avatar
            shape={visible[0].shape}
            color={visible[0].color}
            picture={visible[0].avatarImage}
            size={size * 0.8}
          />
        </span>
      ) : (
        visible.map((member, index) => (
          <span key={member.slug ?? index} className="absolute" style={spots[index]}>
            <Avatar shape={member.shape} color={member.color} picture={member.avatarImage} size={spot} />
          </span>
        ))
      )}
      {count > 0 && (
        <span
          className="absolute grid place-items-center rounded-full border border-line bg-elevated font-medium text-fg"
          style={{ right: 0, bottom: 0, width: size * 0.42, height: size * 0.42, fontSize: Math.max(8, size * 0.2) }}
        >
          +{count}
        </span>
      )}
    </span>
  );
}
