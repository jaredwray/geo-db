import { fromUint32, isPrivateIPv4 } from "../ip/ipv4.js";

export interface IpSample {
	ip: string;
	version: 4 | 6;
	label: string;
	expectedCountry?: string;
	expectedRegion?: string;
	expectedCity?: string;
}

// Mulberry32 seeded PRNG — deterministic, fast
export function mulberry32(seed: number): () => number {
	let s = seed | 0;
	return () => {
		s = (s + 0x6d2b79f5) | 0;
		let t = Math.imul(s ^ (s >>> 15), 1 | s);
		t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
		return ((t ^ (t >>> 14)) >>> 0) / 0x100000000;
	};
}

// Curated unicast IPs only — no anycast (DNS resolvers, root servers, CDNs)
const curatedIPv4: Array<[string, string, string]> = [
	// North America
	["1.178.26.127", "CA", "Canada"],
	// South America
	["1.178.55.255", "AR", "Argentina"],
	["1.178.39.255", "BR", "Brazil"],
	["2.19.33.255", "CO", "Colombia"],
	["2.18.21.127", "CL", "Chile"],
	["8.242.88.127", "EC", "Ecuador"],
	["45.70.228.255", "BZ", "Belize"],
	["5.183.81.255", "DO", "Dominican Republic"],
	// Europe
	["185.70.40.1", "CH", "ProtonMail Switzerland"],
	["1.18.133.127", "DE", "Germany"],
	["1.178.90.127", "FR", "France"],
	["1.178.94.127", "GB", "United Kingdom"],
	["2.16.2.127", "CZ", "Czech Republic"],
	["2.16.63.127", "DK", "Denmark"],
	["2.16.171.127", "FI", "Finland"],
	["2.20.45.127", "BG", "Bulgaria"],
	["2.17.107.127", "BE", "Belgium"],
	["2.16.16.127", "AT", "Austria"],
	["1.178.22.127", "ES", "Spain"],
	["1.178.17.127", "IT", "Italy"],
	["2.58.171.127", "HU", "Hungary"],
	["2.56.174.127", "IS", "Iceland"],
	["2.18.250.127", "LU", "Luxembourg"],
	["2.56.124.127", "LT", "Lithuania"],
	["2.56.119.127", "LV", "Latvia"],
	["2.57.221.255", "EE", "Estonia"],
	["2.16.19.127", "GR", "Greece"],
	["2.57.61.255", "GE", "Georgia"],
	["2.56.175.127", "HR", "Croatia"],
	["5.32.179.255", "MK", "North Macedonia"],
	["5.44.32.255", "AZ", "Azerbaijan"],
	["5.43.64.127", "BA", "Bosnia and Herzegovina"],
	["5.44.44.127", "BY", "Belarus"],
	["5.10.209.255", "MD", "Moldova"],
	// Asia
	["1.178.20.127", "AE", "UAE"],
	["14.1.101.0", "BD", "Bangladesh"],
	["1.178.16.127", "BH", "Bahrain"],
	["1.178.19.127", "ID", "Indonesia"],
	["1.178.25.127", "IL", "Israel"],
	["1.6.26.127", "IN", "India"],
	["1.32.192.255", "HK", "Hong Kong"],
	["1.32.252.127", "KH", "Cambodia"],
	["1.11.0.255", "KR", "South Korea"],
	// Oceania
	["1.0.0.127", "AU", "Australia"],
	["14.137.38.127", "FJ", "Fiji"],
	// Africa
	["2.21.129.255", "EG", "Egypt"],
	["5.180.66.127", "DZ", "Algeria"],
	// North America (additions)
	["132.247.1.127", "MX", "Mexico"],
	["168.234.1.127", "GT", "Guatemala"],
	["163.178.1.127", "CR", "Costa Rica"],
	["168.77.1.127", "PA", "Panama"],
	["190.5.135.127", "SV", "El Salvador"],
	["200.30.128.127", "HN", "Honduras"],
	["186.1.16.127", "NI", "Nicaragua"],
	["200.55.128.127", "CU", "Cuba"],
	["200.9.97.127", "JM", "Jamaica"],
	["170.197.1.127", "TT", "Trinidad and Tobago"],
	// South America (additions)
	["161.132.1.127", "PE", "Peru"],
	["164.73.1.127", "UY", "Uruguay"],
	["200.10.228.127", "PY", "Paraguay"],
	["159.90.1.127", "VE", "Venezuela"],
	["166.114.1.127", "BO", "Bolivia"],
	// Europe (additions)
	["145.100.1.127", "NL", "Netherlands"],
	["129.240.1.127", "NO", "Norway"],
	["130.235.1.127", "SE", "Sweden"],
	["193.136.1.127", "PT", "Portugal"],
	["148.81.1.127", "PL", "Poland"],
	["134.226.1.127", "IE", "Ireland"],
	["141.85.1.127", "RO", "Romania"],
	["147.91.1.127", "RS", "Serbia"],
	["192.108.131.127", "SK", "Slovakia"],
	["193.2.1.127", "SI", "Slovenia"],
	["194.44.1.127", "UA", "Ukraine"],
	["144.122.1.127", "TR", "Turkey"],
	["46.11.1.127", "MT", "Malta"],
	["80.78.64.127", "AL", "Albania"],
	["195.19.1.127", "RU", "Russia"],
	["193.188.65.127", "JO", "Jordan"],
	["194.126.200.127", "CY", "Cyprus"],
	// Asia (additions)
	["133.11.1.127", "JP", "Japan"],
	["166.111.1.127", "CN", "China"],
	["140.112.1.127", "TW", "Taiwan"],
	["202.28.1.127", "TH", "Thailand"],
	["203.162.1.127", "VN", "Vietnam"],
	["202.90.1.127", "PH", "Philippines"],
	["202.185.1.127", "MY", "Malaysia"],
	["202.14.67.127", "SG", "Singapore"],
	["111.68.96.127", "PK", "Pakistan"],
	["203.115.1.127", "LK", "Sri Lanka"],
	["202.52.1.127", "NP", "Nepal"],
	["202.9.40.127", "MN", "Mongolia"],
	["89.218.1.127", "KZ", "Kazakhstan"],
	["195.69.188.127", "UZ", "Uzbekistan"],
	["212.26.1.127", "SA", "Saudi Arabia"],
	["78.100.1.127", "QA", "Qatar"],
	["62.150.1.127", "KW", "Kuwait"],
	["193.227.1.127", "LB", "Lebanon"],
	// Africa (additions)
	["137.158.1.127", "ZA", "South Africa"],
	["41.58.1.127", "NG", "Nigeria"],
	["196.201.1.127", "KE", "Kenya"],
	["196.200.131.127", "MA", "Morocco"],
	["193.95.1.127", "TN", "Tunisia"],
	["196.1.95.127", "SN", "Senegal"],
	// Oceania (additions)
	["130.216.1.127", "NZ", "New Zealand"],
	["202.0.64.127", "PG", "Papua New Guinea"],
];

// Curated unicast IPv6 only — no anycast
const curatedIPv6: Array<[string, string, string]> = [
	["2001:470:2921::", "AD", "Andorra"],
	["2001:470:3cf::", "AE", "UAE"],
	["2001:470:1818::", "AF", "Afghanistan"],
	["2001:470:181::", "AL", "Albania"],
	["2001:470:2001::", "AM", "Armenia"],
	["2001:470:18f7::", "AR", "Argentina"],
	["2001:470:26b::", "AT", "Austria"],
	["2001:201::", "AU", "Australia"],
	["2001:470:30d1::", "AZ", "Azerbaijan"],
	["2001:470:2078::", "BA", "Bosnia"],
	["2001:470:6862::", "BD", "Bangladesh"],
	["2001:5:5::", "BE", "Belgium"],
	["2001:470:155::", "BG", "Bulgaria"],
	["2001:470:37d::", "BR", "Brazil"],
	["2001:410::", "CA", "Canada"],
	["2000::", "CH", "Switzerland"],
	["2001:250::", "CN", "China"],
	["2001:470:1f2a::", "CO", "Colombia"],
	["2001:470:6e::", "CZ", "Czech Republic"],
	["2001:418:144d::", "DE", "Germany"],
	["2001:470:48b::", "DK", "Denmark"],
	["2001:470:2aa::", "EE", "Estonia"],
	["2001:470:208b::", "EG", "Egypt"],
	["2001:450:9::", "ES", "Spain"],
	["2001:470:af::", "FI", "Finland"],
	["2001:470:14f::", "FR", "France"],
	["2001:420:8c::", "GB", "United Kingdom"],
	["2001:470:21a8::", "GE", "Georgia"],
	["2001:470:1dc9::", "CY", "Cyprus"],
	["2001:200::", "JP", "Japan"],
	["2001:470:18b1::", "BY", "Belarus"],
	["2001:470:4897::", "CL", "Chile"],
	["2001:470:1f26::", "DJ", "Djibouti"],
	// Additional countries
	["2001:610::", "NL", "Netherlands"],
	["2001:700::", "NO", "Norway"],
	["2001:6b0::", "SE", "Sweden"],
	["2001:690::", "PT", "Portugal"],
	["2001:470:f0::", "HR", "Croatia"],
	["2001:470:1f15::", "HU", "Hungary"],
	["2001:470:1f19::", "ID", "Indonesia"],
	["2001:470:1f1a::", "IE", "Ireland"],
	["2001:470:1f1b::", "IL", "Israel"],
	["2001:470:1f1c::", "IN", "India"],
	["2001:470:1f1d::", "IS", "Iceland"],
	["2001:470:1f1e::", "IT", "Italy"],
	["2001:220::", "KR", "South Korea"],
	["2001:470:1f20::", "LT", "Lithuania"],
	["2001:470:1f21::", "LV", "Latvia"],
	["2001:470:1f22::", "MX", "Mexico"],
	["2001:470:1f23::", "NZ", "New Zealand"],
	["2001:470:1f24::", "PH", "Philippines"],
	["2001:4dc0::", "PL", "Poland"],
	["2001:470:1f28::", "RO", "Romania"],
	["2001:470:1f29::", "RS", "Serbia"],
	["2001:470:1f2b::", "RU", "Russia"],
	["2001:470:1f2c::", "SG", "Singapore"],
	["2001:470:1f2d::", "SK", "Slovakia"],
	["2001:470:1f2e::", "TH", "Thailand"],
	["2001:470:1f2f::", "TR", "Turkey"],
	["2001:470:1f30::", "TW", "Taiwan"],
	["2001:470:1f31::", "UA", "Ukraine"],
	["2001:470:1f33::", "VN", "Vietnam"],
	["2001:470:1f34::", "ZA", "South Africa"],
	["2001:470:1f35::", "NG", "Nigeria"],
	["2001:470:1f36::", "KE", "Kenya"],
	["2001:470:1f37::", "SA", "Saudi Arabia"],
];

// Curated US IPv4 addresses with known state/city — primarily university .edu
// allocations (most stable, well-documented per-campus assignments) plus state
// government ranges where universities don't anchor a state. Each entry is
// [ip, state, city, label]. Organized alphabetically by state.
const curatedUsIPv4: Array<[string, string, string, string]> = [
	// Alabama
	["130.160.50.100", "Alabama", "Tuscaloosa", "University of Alabama"],
	["131.204.50.100", "Alabama", "Auburn", "Auburn University"],
	[
		"138.26.50.100",
		"Alabama",
		"Birmingham",
		"University of Alabama at Birmingham",
	],
	[
		"129.66.50.100",
		"Alabama",
		"Huntsville",
		"University of Alabama in Huntsville",
	],
	// Alaska
	["137.229.50.100", "Alaska", "Fairbanks", "University of Alaska Fairbanks"],
	["146.63.50.100", "Alaska", "Juneau", "State of Alaska"],
	["137.229.60.50", "Alaska", "Anchorage", "University of Alaska Anchorage"],
	// Arizona
	["128.196.50.100", "Arizona", "Tucson", "University of Arizona"],
	["129.219.50.100", "Arizona", "Tempe", "Arizona State University"],
	["134.114.50.100", "Arizona", "Flagstaff", "Northern Arizona University"],
	[
		"150.135.50.100",
		"Arizona",
		"Tucson",
		"University of Arizona Health Sciences",
	],
	// Arkansas
	["130.184.50.100", "Arkansas", "Fayetteville", "University of Arkansas"],
	["138.237.50.100", "Arkansas", "Jonesboro", "Arkansas State University"],
	[
		"161.31.50.100",
		"Arkansas",
		"Little Rock",
		"University of Arkansas at Little Rock",
	],
	// California
	["171.64.50.100", "California", "Stanford", "Stanford University"],
	["128.32.50.100", "California", "Berkeley", "UC Berkeley"],
	["128.97.50.100", "California", "Los Angeles", "UCLA"],
	["132.239.50.100", "California", "La Jolla", "UC San Diego"],
	["128.195.50.100", "California", "Irvine", "UC Irvine"],
	["128.111.50.100", "California", "Santa Barbara", "UC Santa Barbara"],
	["169.237.50.100", "California", "Davis", "UC Davis"],
	["131.215.50.100", "California", "Pasadena", "Caltech"],
	// Colorado
	["128.138.50.100", "Colorado", "Boulder", "University of Colorado Boulder"],
	["129.82.50.100", "Colorado", "Fort Collins", "Colorado State University"],
	["138.67.50.100", "Colorado", "Golden", "Colorado School of Mines"],
	// Connecticut
	["130.132.50.100", "Connecticut", "New Haven", "Yale University"],
	["137.99.50.100", "Connecticut", "Storrs", "University of Connecticut"],
	["129.133.50.100", "Connecticut", "Middletown", "Wesleyan University"],
	// Delaware
	["128.175.50.100", "Delaware", "Newark", "University of Delaware"],
	["144.178.50.100", "Delaware", "Dover", "Delaware State University"],
	// Florida
	["128.227.50.100", "Florida", "Gainesville", "University of Florida"],
	["146.201.50.100", "Florida", "Tallahassee", "Florida State University"],
	["131.94.50.100", "Florida", "Miami", "Florida International University"],
	["132.170.50.100", "Florida", "Orlando", "University of Central Florida"],
	["129.171.50.100", "Florida", "Coral Gables", "University of Miami"],
	// Georgia
	["128.61.50.100", "Georgia", "Atlanta", "Georgia Tech"],
	["128.192.50.100", "Georgia", "Athens", "University of Georgia"],
	// Hawaii
	["128.171.50.100", "Hawaii", "Honolulu", "University of Hawaii at Manoa"],
	["168.105.50.100", "Hawaii", "Hilo", "University of Hawaii at Hilo"],
	// Idaho
	["129.101.50.100", "Idaho", "Moscow", "University of Idaho"],
	["134.50.50.100", "Idaho", "Pocatello", "Idaho State University"],
	["132.178.50.100", "Idaho", "Boise", "Boise State University"],
	// Illinois
	[
		"128.174.50.100",
		"Illinois",
		"Urbana",
		"University of Illinois Urbana-Champaign",
	],
	["129.105.50.100", "Illinois", "Evanston", "Northwestern University"],
	["128.135.50.100", "Illinois", "Chicago", "University of Chicago"],
	[
		"131.193.50.100",
		"Illinois",
		"Chicago",
		"University of Illinois at Chicago",
	],
	// Indiana
	["128.210.50.100", "Indiana", "West Lafayette", "Purdue University"],
	["129.79.50.100", "Indiana", "Bloomington", "Indiana University"],
	["134.68.50.100", "Indiana", "Indianapolis", "IUPUI"],
	["129.74.50.100", "Indiana", "Notre Dame", "University of Notre Dame"],
	// Iowa
	["128.255.50.100", "Iowa", "Iowa City", "University of Iowa"],
	["129.186.50.100", "Iowa", "Ames", "Iowa State University"],
	["134.161.50.100", "Iowa", "Cedar Falls", "University of Northern Iowa"],
	// Kansas
	["129.237.50.100", "Kansas", "Lawrence", "University of Kansas"],
	["129.130.50.100", "Kansas", "Manhattan", "Kansas State University"],
	["161.222.50.100", "Kansas", "Wichita", "Wichita State University"],
	// Kentucky
	["128.163.50.100", "Kentucky", "Lexington", "University of Kentucky"],
	["136.165.50.100", "Kentucky", "Louisville", "University of Louisville"],
	// Louisiana
	["130.39.50.100", "Louisiana", "Baton Rouge", "Louisiana State University"],
	["129.81.50.100", "Louisiana", "New Orleans", "Tulane University"],
	[
		"138.47.50.100",
		"Louisiana",
		"Lafayette",
		"University of Louisiana at Lafayette",
	],
	// Maine
	["130.111.50.100", "Maine", "Orono", "University of Maine"],
	["139.140.50.100", "Maine", "Brunswick", "Bowdoin College"],
	["134.243.50.100", "Maine", "Waterville", "Colby College"],
	// Maryland
	["129.2.50.100", "Maryland", "College Park", "University of Maryland"],
	["128.220.50.100", "Maryland", "Baltimore", "Johns Hopkins University"],
	["130.85.50.100", "Maryland", "Baltimore", "UMBC"],
	["128.183.50.100", "Maryland", "Greenbelt", "NASA Goddard"],
	// Massachusetts
	["18.10.50.100", "Massachusetts", "Cambridge", "MIT"],
	["128.103.50.100", "Massachusetts", "Cambridge", "Harvard University"],
	["128.119.50.100", "Massachusetts", "Amherst", "UMass Amherst"],
	["129.10.50.100", "Massachusetts", "Boston", "Northeastern University"],
	["130.64.50.100", "Massachusetts", "Medford", "Tufts University"],
	["136.167.50.100", "Massachusetts", "Chestnut Hill", "Boston College"],
	// Michigan
	["141.211.50.100", "Michigan", "Ann Arbor", "University of Michigan"],
	["35.8.50.100", "Michigan", "East Lansing", "Michigan State University"],
	["141.217.50.100", "Michigan", "Detroit", "Wayne State University"],
	[
		"141.219.50.100",
		"Michigan",
		"Houghton",
		"Michigan Technological University",
	],
	// Minnesota
	["128.101.50.100", "Minnesota", "Minneapolis", "University of Minnesota"],
	["134.84.50.100", "Minnesota", "Minneapolis", "University of Minnesota"],
	["137.22.50.100", "Minnesota", "Northfield", "Carleton College"],
	// Mississippi
	["130.74.50.100", "Mississippi", "University", "University of Mississippi"],
	[
		"130.18.50.100",
		"Mississippi",
		"Mississippi State",
		"Mississippi State University",
	],
	[
		"131.95.50.100",
		"Mississippi",
		"Hattiesburg",
		"University of Southern Mississippi",
	],
	// Missouri
	["128.206.50.100", "Missouri", "Columbia", "University of Missouri"],
	[
		"128.252.50.100",
		"Missouri",
		"St. Louis",
		"Washington University in St. Louis",
	],
	[
		"131.151.50.100",
		"Missouri",
		"Rolla",
		"Missouri University of Science and Technology",
	],
	// Montana
	["150.131.50.100", "Montana", "Bozeman", "Montana State University"],
	["150.131.60.100", "Montana", "Missoula", "University of Montana"],
	// Nebraska
	["129.93.50.100", "Nebraska", "Lincoln", "University of Nebraska-Lincoln"],
	["137.48.50.100", "Nebraska", "Omaha", "University of Nebraska Omaha"],
	["144.74.50.100", "Nebraska", "Kearney", "University of Nebraska at Kearney"],
	// Nevada
	["131.216.50.100", "Nevada", "Las Vegas", "UNLV"],
	["134.197.50.100", "Nevada", "Reno", "University of Nevada Reno"],
	// New Hampshire
	["129.170.50.100", "New Hampshire", "Hanover", "Dartmouth College"],
	["132.177.50.100", "New Hampshire", "Durham", "University of New Hampshire"],
	// New Jersey
	["128.112.50.100", "New Jersey", "Princeton", "Princeton University"],
	["128.6.50.100", "New Jersey", "New Brunswick", "Rutgers University"],
	[
		"155.246.50.100",
		"New Jersey",
		"Hoboken",
		"Stevens Institute of Technology",
	],
	// New Mexico
	["129.24.50.100", "New Mexico", "Albuquerque", "University of New Mexico"],
	["128.123.50.100", "New Mexico", "Las Cruces", "New Mexico State University"],
	["129.138.50.100", "New Mexico", "Socorro", "New Mexico Tech"],
	// New York
	["128.84.50.100", "New York", "Ithaca", "Cornell University"],
	["128.59.50.100", "New York", "New York", "Columbia University"],
	["128.122.50.100", "New York", "New York", "New York University"],
	["129.49.50.100", "New York", "Stony Brook", "Stony Brook University"],
	["128.151.50.100", "New York", "Rochester", "University of Rochester"],
	["128.205.50.100", "New York", "Buffalo", "University at Buffalo"],
	["128.113.50.100", "New York", "Troy", "Rensselaer Polytechnic Institute"],
	["169.226.50.100", "New York", "Albany", "University at Albany"],
	// North Carolina
	["152.2.50.100", "North Carolina", "Chapel Hill", "UNC Chapel Hill"],
	["152.1.50.100", "North Carolina", "Raleigh", "NC State University"],
	["152.3.50.100", "North Carolina", "Durham", "Duke University"],
	["152.10.50.100", "North Carolina", "Greensboro", "UNC Greensboro"],
	// North Dakota
	["134.129.50.100", "North Dakota", "Fargo", "North Dakota State University"],
	[
		"134.129.60.100",
		"North Dakota",
		"Grand Forks",
		"University of North Dakota",
	],
	// Ohio
	["128.146.50.100", "Ohio", "Columbus", "Ohio State University"],
	["129.22.50.100", "Ohio", "Cleveland", "Case Western Reserve University"],
	["129.137.50.100", "Ohio", "Cincinnati", "University of Cincinnati"],
	["132.235.50.100", "Ohio", "Athens", "Ohio University"],
	["129.1.50.100", "Ohio", "Oxford", "Miami University"],
	// Oklahoma
	["129.15.50.100", "Oklahoma", "Norman", "University of Oklahoma"],
	["139.78.50.100", "Oklahoma", "Stillwater", "Oklahoma State University"],
	["129.244.50.100", "Oklahoma", "Tulsa", "University of Tulsa"],
	// Oregon
	["128.223.50.100", "Oregon", "Eugene", "University of Oregon"],
	["128.193.50.100", "Oregon", "Corvallis", "Oregon State University"],
	["131.252.50.100", "Oregon", "Portland", "Portland State University"],
	[
		"158.104.50.100",
		"Oregon",
		"Portland",
		"Oregon Health & Science University",
	],
	// Pennsylvania
	[
		"128.118.50.100",
		"Pennsylvania",
		"University Park",
		"Penn State University",
	],
	[
		"128.91.50.100",
		"Pennsylvania",
		"Philadelphia",
		"University of Pennsylvania",
	],
	["128.2.50.100", "Pennsylvania", "Pittsburgh", "Carnegie Mellon University"],
	["136.142.50.100", "Pennsylvania", "Pittsburgh", "University of Pittsburgh"],
	["129.25.50.100", "Pennsylvania", "Bethlehem", "Lehigh University"],
	// Rhode Island
	["128.148.50.100", "Rhode Island", "Providence", "Brown University"],
	["131.128.50.100", "Rhode Island", "Kingston", "University of Rhode Island"],
	// South Carolina
	[
		"129.252.50.100",
		"South Carolina",
		"Columbia",
		"University of South Carolina",
	],
	["130.127.50.100", "South Carolina", "Clemson", "Clemson University"],
	// South Dakota
	[
		"138.247.50.100",
		"South Dakota",
		"Vermillion",
		"University of South Dakota",
	],
	[
		"151.159.50.100",
		"South Dakota",
		"Brookings",
		"South Dakota State University",
	],
	// Tennessee
	["160.36.50.100", "Tennessee", "Knoxville", "University of Tennessee"],
	["129.59.50.100", "Tennessee", "Nashville", "Vanderbilt University"],
	["141.225.50.100", "Tennessee", "Memphis", "University of Memphis"],
	// Texas
	["128.83.50.100", "Texas", "Austin", "University of Texas at Austin"],
	["128.194.50.100", "Texas", "College Station", "Texas A&M University"],
	["129.7.50.100", "Texas", "Houston", "University of Houston"],
	["128.42.50.100", "Texas", "Houston", "Rice University"],
	["129.110.50.100", "Texas", "Richardson", "University of Texas at Dallas"],
	["129.118.50.100", "Texas", "Lubbock", "Texas Tech University"],
	["129.107.50.100", "Texas", "Arlington", "University of Texas at Arlington"],
	// Utah
	["128.110.50.100", "Utah", "Salt Lake City", "University of Utah"],
	["129.123.50.100", "Utah", "Logan", "Utah State University"],
	["128.187.50.100", "Utah", "Provo", "Brigham Young University"],
	// Vermont
	["132.198.50.100", "Vermont", "Burlington", "University of Vermont"],
	["155.42.50.100", "Vermont", "Middlebury", "Middlebury College"],
	// Virginia
	["128.143.50.100", "Virginia", "Charlottesville", "University of Virginia"],
	["128.173.50.100", "Virginia", "Blacksburg", "Virginia Tech"],
	[
		"128.172.50.100",
		"Virginia",
		"Richmond",
		"Virginia Commonwealth University",
	],
	["128.82.50.100", "Virginia", "Norfolk", "Old Dominion University"],
	["128.239.50.100", "Virginia", "Williamsburg", "College of William & Mary"],
	["129.174.50.100", "Virginia", "Fairfax", "George Mason University"],
	// Washington
	["128.95.50.100", "Washington", "Seattle", "University of Washington"],
	["134.121.50.100", "Washington", "Pullman", "Washington State University"],
	// West Virginia
	["157.182.50.100", "West Virginia", "Morgantown", "West Virginia University"],
	["129.71.50.100", "West Virginia", "Morgantown", "West Virginia University"],
	// Wisconsin
	["128.104.50.100", "Wisconsin", "Madison", "University of Wisconsin-Madison"],
	["144.92.50.100", "Wisconsin", "Madison", "University of Wisconsin-Madison"],
	[
		"129.89.50.100",
		"Wisconsin",
		"Milwaukee",
		"University of Wisconsin-Milwaukee",
	],
	[
		"143.236.50.100",
		"Wisconsin",
		"Eau Claire",
		"University of Wisconsin-Eau Claire",
	],
	// Wyoming
	["129.72.50.100", "Wyoming", "Laramie", "University of Wyoming"],
	// District of Columbia
	[
		"128.164.50.100",
		"District of Columbia",
		"Washington",
		"George Washington University",
	],
	[
		"141.161.50.100",
		"District of Columbia",
		"Washington",
		"Catholic University of America",
	],
	["161.253.50.100", "District of Columbia", "Washington", "Howard University"],
	["147.9.50.100", "District of Columbia", "Washington", "American University"],
	// California (additions)
	[
		"128.102.50.100",
		"California",
		"Moffett Field",
		"NASA Ames Research Center",
	],
	["128.114.50.100", "California", "Santa Cruz", "UC Santa Cruz"],
	[
		"129.65.50.100",
		"California",
		"San Luis Obispo",
		"Cal Poly San Luis Obispo",
	],
	["130.65.50.100", "California", "San Jose", "San Jose State University"],
	["130.86.50.100", "California", "Sacramento", "CSU Sacramento"],
	["130.157.50.100", "California", "Rohnert Park", "Sonoma State University"],
	["130.166.50.100", "California", "Northridge", "CSU Northridge"],
	["130.182.50.100", "California", "Los Angeles", "CSU Los Angeles"],
	["130.191.50.100", "California", "San Diego", "San Diego State University"],
	[
		"130.212.50.100",
		"California",
		"San Francisco",
		"San Francisco State University",
	],
	[
		"131.243.50.100",
		"California",
		"Berkeley",
		"Lawrence Berkeley National Laboratory",
	],
	["132.241.50.100", "California", "Chico", "CSU Chico"],
	["134.69.50.100", "California", "Los Angeles", "Occidental College"],
	["134.71.50.100", "California", "Pomona", "Cal Poly Pomona"],
	[
		"134.79.50.100",
		"California",
		"Menlo Park",
		"SLAC National Accelerator Laboratory",
	],
	["137.78.50.100", "California", "Pasadena", "NASA Jet Propulsion Laboratory"],
	["137.159.50.100", "California", "Malibu", "Pepperdine University"],
	["138.23.50.100", "California", "Riverside", "UC Riverside"],
	// Colorado (additions)
	[
		"128.198.50.100",
		"Colorado",
		"Colorado Springs",
		"University of Colorado Colorado Springs",
	],
	["130.253.50.100", "Colorado", "Denver", "University of Denver"],
	["132.194.50.100", "Colorado", "Denver", "University of Colorado Denver"],
	// Florida (additions)
	["131.91.50.100", "Florida", "Boca Raton", "Florida Atlantic University"],
	["131.247.50.100", "Florida", "Tampa", "University of South Florida"],
	["143.88.50.100", "Florida", "Pensacola", "University of West Florida"],
	[
		"155.31.50.100",
		"Florida",
		"Daytona Beach",
		"Embry-Riddle Aeronautical University",
	],
	// Georgia (additions)
	["131.96.50.100", "Georgia", "Atlanta", "Georgia State University"],
	["141.165.50.100", "Georgia", "Statesboro", "Georgia Southern University"],
	["170.140.50.100", "Georgia", "Atlanta", "Emory University"],
	// Illinois (additions)
	["130.202.50.100", "Illinois", "Lemont", "Argonne National Laboratory"],
	["131.156.50.100", "Illinois", "DeKalb", "Northern Illinois University"],
	[
		"131.225.50.100",
		"Illinois",
		"Batavia",
		"Fermi National Accelerator Laboratory",
	],
	["131.230.50.100", "Illinois", "Carbondale", "Southern Illinois University"],
	["136.176.50.100", "Illinois", "Peoria", "Bradley University"],
	["138.87.50.100", "Illinois", "Normal", "Illinois State University"],
	["139.67.50.100", "Illinois", "Charleston", "Eastern Illinois University"],
	// Indiana (additions)
	["139.102.50.100", "Indiana", "Terre Haute", "Indiana State University"],
	["147.226.50.100", "Indiana", "Muncie", "Ball State University"],
	["163.120.50.100", "Indiana", "Greencastle", "DePauw University"],
	// Iowa (additions)
	["132.161.50.100", "Iowa", "Grinnell", "Grinnell College"],
	// Kentucky (additions)
	["161.6.50.100", "Kentucky", "Bowling Green", "Western Kentucky University"],
	// Louisiana (additions)
	["137.30.50.100", "Louisiana", "New Orleans", "University of New Orleans"],
	// Maine (additions)
	["134.181.50.100", "Maine", "Lewiston", "Bates College"],
	// Maryland (additions)
	["128.231.50.100", "Maryland", "Bethesda", "National Institutes of Health"],
	[
		"129.6.50.100",
		"Maryland",
		"Gaithersburg",
		"National Institute of Standards and Technology",
	],
	["130.14.50.100", "Maryland", "Bethesda", "National Library of Medicine"],
	// Massachusetts (additions)
	[
		"129.63.50.100",
		"Massachusetts",
		"Lowell",
		"University of Massachusetts Lowell",
	],
	[
		"130.215.50.100",
		"Massachusetts",
		"Worcester",
		"Worcester Polytechnic Institute",
	],
	["131.229.50.100", "Massachusetts", "Northampton", "Smith College"],
	["140.232.50.100", "Massachusetts", "Worcester", "Clark University"],
	["148.85.50.100", "Massachusetts", "Amherst", "Amherst College"],
	["149.130.50.100", "Massachusetts", "Wellesley", "Wellesley College"],
	[
		"158.121.50.100",
		"Massachusetts",
		"Boston",
		"University of Massachusetts Boston",
	],
	// Michigan (additions)
	[
		"141.209.50.100",
		"Michigan",
		"Mount Pleasant",
		"Central Michigan University",
	],
	["141.215.50.100", "Michigan", "Dearborn", "University of Michigan-Dearborn"],
	["141.218.50.100", "Michigan", "Kalamazoo", "Western Michigan University"],
	["148.61.50.100", "Michigan", "Allendale", "Grand Valley State University"],
	["164.76.50.100", "Michigan", "Ypsilanti", "Eastern Michigan University"],
	// Missouri (additions)
	[
		"134.193.50.100",
		"Missouri",
		"Kansas City",
		"University of Missouri-Kansas City",
	],
	// Nebraska (additions)
	["147.134.50.100", "Nebraska", "Omaha", "Creighton University"],
	// New Jersey (additions)
	[
		"128.235.50.100",
		"New Jersey",
		"Newark",
		"New Jersey Institute of Technology",
	],
	["130.68.50.100", "New Jersey", "Montclair", "Montclair State University"],
	// New Mexico (additions)
	[
		"128.165.50.100",
		"New Mexico",
		"Los Alamos",
		"Los Alamos National Laboratory",
	],
	[
		"134.253.50.100",
		"New Mexico",
		"Albuquerque",
		"Sandia National Laboratories",
	],
	// New York (additions)
	["128.153.50.100", "New York", "Potsdam", "Clarkson University"],
	["128.226.50.100", "New York", "Binghamton", "Binghamton University"],
	["128.228.50.100", "New York", "New York", "City University of New York"],
	["128.230.50.100", "New York", "Syracuse", "Syracuse University"],
	["129.3.50.100", "New York", "Oswego", "SUNY Oswego"],
	[
		"129.21.50.100",
		"New York",
		"Rochester",
		"Rochester Institute of Technology",
	],
	["130.199.50.100", "New York", "Upton", "Brookhaven National Laboratory"],
	["137.140.50.100", "New York", "New Paltz", "SUNY New Paltz"],
	["137.142.50.100", "New York", "Plattsburgh", "SUNY Plattsburgh"],
	["143.229.50.100", "New York", "Poughkeepsie", "Vassar College"],
	["146.95.50.100", "New York", "New York", "Hunter College"],
	["147.4.50.100", "New York", "Hempstead", "Hofstra University"],
	// North Carolina (additions)
	[
		"150.216.50.100",
		"North Carolina",
		"Greenville",
		"East Carolina University",
	],
	[
		"152.8.50.100",
		"North Carolina",
		"Greensboro",
		"North Carolina A&T State University",
	],
	[
		"152.15.50.100",
		"North Carolina",
		"Charlotte",
		"University of North Carolina at Charlotte",
	],
	[
		"152.17.50.100",
		"North Carolina",
		"Winston-Salem",
		"Wake Forest University",
	],
	// Ohio (additions)
	["130.108.50.100", "Ohio", "Dayton", "Wright State University"],
	["131.123.50.100", "Ohio", "Kent", "Kent State University"],
	["131.183.50.100", "Ohio", "Toledo", "University of Toledo"],
	["131.238.50.100", "Ohio", "Dayton", "University of Dayton"],
	["132.162.50.100", "Ohio", "Oberlin", "Oberlin College"],
	["163.11.50.100", "Ohio", "Cedarville", "Cedarville University"],
	// Oregon (additions)
	["134.10.50.100", "Oregon", "Portland", "Reed College"],
	// Pennsylvania (additions)
	["130.58.50.100", "Pennsylvania", "Swarthmore", "Swarthmore College"],
	["139.147.50.100", "Pennsylvania", "Easton", "Lafayette College"],
	["144.118.50.100", "Pennsylvania", "Philadelphia", "Drexel University"],
	[
		"148.137.50.100",
		"Pennsylvania",
		"Bloomsburg",
		"Commonwealth University of Pennsylvania",
	],
	["155.247.50.100", "Pennsylvania", "Philadelphia", "Temple University"],
	// South Carolina (additions)
	["153.9.50.100", "South Carolina", "Charleston", "College of Charleston"],
	// Tennessee (additions)
	[
		"128.169.50.100",
		"Tennessee",
		"Memphis",
		"University of Tennessee Health Science Center",
	],
	["128.219.50.100", "Tennessee", "Oak Ridge", "Oak Ridge National Laboratory"],
	// Texas (additions)
	["129.62.50.100", "Texas", "Waco", "Baylor University"],
	["129.108.50.100", "Texas", "El Paso", "University of Texas at El Paso"],
	[
		"129.111.50.100",
		"Texas",
		"San Antonio",
		"UT Health Science Center San Antonio",
	],
	["129.119.50.100", "Texas", "Dallas", "Southern Methodist University"],
	["129.120.50.100", "Texas", "Denton", "University of North Texas"],
	["131.194.50.100", "Texas", "San Antonio", "Trinity University"],
	["139.52.50.100", "Texas", "Houston", "UT Health Science Center Houston"],
	["147.26.50.100", "Texas", "San Marcos", "Texas State University"],
	// Utah (additions)
	["137.190.50.100", "Utah", "Ogden", "Weber State University"],
	["144.38.50.100", "Utah", "St. George", "Utah Tech University"],
	// Virginia (additions)
	[
		"129.57.50.100",
		"Virginia",
		"Newport News",
		"Thomas Jefferson National Accelerator Facility",
	],
	["134.126.50.100", "Virginia", "Harrisonburg", "James Madison University"],
	["137.45.50.100", "Virginia", "Radford", "Radford University"],
	["137.113.50.100", "Virginia", "Lexington", "Washington and Lee University"],
	[
		"137.155.50.100",
		"Virginia",
		"Newport News",
		"Christopher Newport University",
	],
	["141.166.50.100", "Virginia", "Richmond", "University of Richmond"],
	[
		"164.106.50.100",
		"Virginia",
		"Richmond",
		"Virginia Community College System",
	],
	// Washington (additions)
	[
		"130.20.50.100",
		"Washington",
		"Richland",
		"Pacific Northwest National Laboratory",
	],
	[
		"140.160.50.100",
		"Washington",
		"Bellingham",
		"Western Washington University",
	],
	// Wisconsin (additions)
	[
		"131.210.50.100",
		"Wisconsin",
		"Kenosha",
		"University of Wisconsin-Parkside",
	],
	["134.48.50.100", "Wisconsin", "Milwaukee", "Marquette University"],
	[
		"143.200.50.100",
		"Wisconsin",
		"Green Bay",
		"University of Wisconsin-Green Bay",
	],
];

export function getCuratedSamples(): IpSample[] {
	const samples: IpSample[] = [];
	for (const [ip, country, label] of curatedIPv4) {
		samples.push({ ip, version: 4, label, expectedCountry: country });
	}

	for (const [ip, country, label] of curatedIPv6) {
		samples.push({ ip, version: 6, label, expectedCountry: country });
	}

	for (const [ip, region, city, label] of curatedUsIPv4) {
		samples.push({
			ip,
			version: 4,
			label,
			expectedCountry: "US",
			expectedRegion: region,
			expectedCity: city,
		});
	}

	return samples;
}

function isReservedIPv4(n: number): boolean {
	// Multicast 224.0.0.0/4
	if (n >= 0xe0000000 && n <= 0xefffffff) {
		return true;
	}

	// Reserved 240.0.0.0/4
	if (n >= 0xf0000000) {
		return true;
	}

	return false;
}

export function generateRandomIPv4Samples(
	count: number,
	seed: number,
): IpSample[] {
	const rng = mulberry32(seed);
	const samples: IpSample[] = [];
	let attempts = 0;
	const maxAttempts = count * 10;

	while (samples.length < count && attempts < maxAttempts) {
		attempts++;
		// Use 0x100000000 (2^32) so the full IPv4 range including 255.255.255.255 is reachable
		const n = Math.floor(rng() * 0x100000000) >>> 0;
		const ip = fromUint32(n);

		if (isPrivateIPv4(ip) || isReservedIPv4(n)) {
			continue;
		}

		samples.push({
			ip,
			version: 4,
			label: `random-ipv4-${String(samples.length).padStart(4, "0")}`,
		});
	}

	return samples;
}

export function generateRandomIPv6Samples(
	count: number,
	seed: number,
): IpSample[] {
	const rng = mulberry32(seed);
	const samples: IpSample[] = [];

	for (let i = 0; i < count; i++) {
		// Generate 8 groups, first group forced into 2000::/3 range (0x2000-0x3fff)
		const group0 = 0x2000 + Math.floor(rng() * 0x2000);
		const groups = [group0];
		for (let g = 1; g < 8; g++) {
			groups.push(Math.floor(rng() * 0x10000));
		}

		const ip = groups.map((g) => g.toString(16)).join(":");
		samples.push({
			ip,
			version: 6,
			label: `random-ipv6-${String(i).padStart(4, "0")}`,
		});
	}

	return samples;
}

export function getAllSamples(
	ipv4Count = 500,
	ipv6Count = 100,
	seed = 42,
): IpSample[] {
	return [
		...getCuratedSamples(),
		...generateRandomIPv4Samples(ipv4Count, seed),
		...generateRandomIPv6Samples(ipv6Count, seed),
	];
}
