import type { groupsHome } from './i18n-groups.ts';

export const groupsHomeEn: Record<keyof typeof groupsHome, string> = {
  'gh.mine': 'My company', 'gh.myGroups': 'My groups', 'gh.withCompany': 'Group with another company',
  'gh.view': 'How to view groups', 'gh.recent': 'Recent', 'gh.byCompany': 'By company',
  'gh.community': 'community', 'gh.communities': 'communities', 'gh.chat': 'chat', 'gh.chats': 'chats',
  'gh.fold': 'Collapse {name}', 'gh.unfold': 'Expand {name}',
  'gh.guest': 'Guest', 'gh.pending': 'Pending', 'gh.draft': 'Draft',
  'gh.group': 'Group', 'gh.invite': 'Invite', 'gh.manage': 'Manage company', 'gh.firstOwn': 'Create your team’s first group',
  'gh.sharedOne': 'more with other companies', 'gh.sharedMany': 'more with other companies', 'gh.extraOne': 'more group', 'gh.extraMany': 'more groups',
  'gh.alsoWith': 'Also with other companies', 'gh.alsoIn': 'Also in', 'gh.unseen': '{name} can’t see these',
  'gh.waiting': 'not here yet', 'gh.none': 'You don’t have groups with just {name} yet.', 'gh.noneOwn': 'Your team has no groups yet.',
  'gh.meet': 'Work with another company in the same chat', 'gh.meetHow': 'Create a group and share the link. Everyone joins as part of their company, and here you can see who each conversation is with.',
  'gh.peopleOf': '{people} from {companies}',
  'gh.requestOne': 'person asks to join', 'gh.requestMany': 'people ask to join', 'gh.explore': 'Explore {n} more groups', 'gh.exploreOne': 'Explore 1 more group',
  'gh.newOne': 'new', 'gh.newMany': 'new', 'gh.store': 'Store', 'gh.dueOne': 'payment due', 'gh.dueMany': 'payments due', 'gh.confirmOne': 'payment to confirm', 'gh.confirmMany': 'payments to confirm', 'gh.anonHint': 'Nobody sees who writes',
  'co.profile': 'Company', 'co.view': 'See {name}’s profile', 'co.viewCommunity': 'See the {name} community', 'co.openChat': 'Open the chat “{name}”', 'co.gone': 'You no longer share anything with this company.',
  'co.verified': 'Verified company', 'co.waitingHow': 'Nobody from {name} has joined yet. Invite someone and you’ll all see the same chat.',
  'co.manage': 'Manage', 'co.where': 'In which group?', 'co.write': 'Message {name}', 'co.noTasks': 'No open tasks.', 'co.others': 'The rest', 'co.open': 'Open',
  'co.communities': 'Communities in common', 'co.hosts': 'Communities it runs', 'co.runs': 'Runs it', 'co.fromIt': '{people} from there',
  'co.aboutIt': 'About {name}', 'co.since': 'Since {year}',
};
